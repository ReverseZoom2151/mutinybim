import { fingerprintElement, type ElementEntry, type ModelDiff } from "./fingerprint";

/**
 * The mechanical checker: a run's drafted checks (`check_positive`,
 * `check_negative`, `nothing_else_changed`) evaluated against its model at
 * the end, its model diff, its trace and its reply. Diagnostic only: it
 * gates nothing, scores nothing and keeps no leaderboard.
 *
 * Many drafted `final_model` assertions are prose. This file reads a small,
 * explicit language that covers the forms the request set uses (see
 * ASSERTION_FORMS) and marks any assertion it can't read whole as
 * `unchecked`, with the reason, rather than guessing. An assertion is
 * checked only when every one of its clauses is read. Pure: no file access.
 */

export const CHECKS_SCHEMA = "mutinybench.checks/1";

export type CheckStatus = "pass" | "fail" | "unchecked";

export interface CheckItem {
  /** Where the check is in the request line: "positive[0].assert[1]", "negative[2]", "nothing_else_changed.may_add". */
  readonly id: string;
  readonly group: "positive" | "negative" | "nothing_else_changed";
  readonly on: string;
  readonly text: string;
  readonly status: CheckStatus;
  readonly reason: string;
}

/** The forms of a `final_model` assertion this checker reads. Anything else is `unchecked`. */
export const ASSERTION_FORMS: readonly string[] = [
  "SELECTOR: count OP N                       (count of the selected elements; a trailing '(note)' is ignored)",
  "SELECTOR: count = base count [+|- N]  /  count identical to base",
  "SELECTOR: FIELD OP VALUE [±TOL], ...       (every selected element; at least one must be selected)",
  "SELECTOR: FIELD is set  /  no FIELD        (present and not empty / absent or empty)",
  "SELECTOR: FIELD count OP N                 (length of a list field, e.g. members count = 6)",
  "SELECTOR: FIELD include[s] VALUE           (a list field holds VALUE)",
  "SELECTOR: FIELDs = {A, B}                  (the set of FIELD over the selection, e.g. numbers = {A-201, A-202})",
  "SELECTOR: FIELD contains 'X'  /  FIELD starts with X",
  "SELECTOR: position (X, Y) ±TOL",
  "SELECTOR: on NAME                          (every selected element is on that level, owner, sheet, host or source)",
  "SELECTOR: CLAUSE or CLAUSE                 (either holds)",
  "SELECTOR: each CLAUSE                      ('each' is the default: a clause holds for every selected element)",
  "SELECTOR: identical to base                (same ids, same fingerprints as the starting model)",
  "SELECTOR: CLAUSE; SELECTOR2: CLAUSE        (a second assertion after ';' with its own selector; both must hold)",
  "SELECTOR count OP N                        (no colon; used by check_negative)",
  "NAME unchanged  /  KIND NAME unchanged",
  "ELEMENT-ID.FIELD OP VALUE",
  "SELECTOR := [every] KIND [where COND and COND ...] [on NAME]  |  KIND NAME  |  NAME  |  element of kind KIND",
  "COND := FIELD OP VALUE [±TOL]  |  FIELD in (A, B)  |  FIELD starts with X  |  FIELD contains 'X'  |  COND or COND",
  "NAME := an element's id, mark, name or number (one element); 'on NAME' matches its level, owner, sheet, host or source",
  "FIELD := a dotted path (size.diameter, links.w, types[0].type_id); derived: level (the level's name), plan length (a segment's length in plan)",
  "VALUE := N [mm|in|ft|m]  |  'text'  |  bare text  |  [A, B] (a list)  |  true | false; an id field also matches the element's mark, name or number",
  "OP := = | != | >= | <= | > | <",
];

type Json = unknown;
type El = Record<string, unknown>;
type Op = "=" | "!=" | ">=" | "<=" | ">" | "<";

type Value =
  | { readonly t: "num"; readonly n: number; readonly unit: string | null }
  | { readonly t: "str"; readonly s: string }
  | { readonly t: "bool"; readonly b: boolean }
  | { readonly t: "list"; readonly items: readonly Value[] };

interface Tol {
  readonly n: number;
  readonly unit: string | null;
}

type Cond =
  | { readonly c: "cmp"; readonly path: string; readonly op: Op; readonly value: Value; readonly tol: Tol | null }
  | { readonly c: "in"; readonly path: string; readonly values: readonly Value[] }
  | { readonly c: "starts"; readonly path: string; readonly prefix: string }
  | { readonly c: "contains"; readonly path: string; readonly part: string }
  | { readonly c: "any"; readonly alts: readonly Cond[] };

interface Selector {
  readonly kind: string | null;
  readonly conds: readonly Cond[];
  readonly on: string | null;
  readonly name: string | null;
  readonly text: string;
}

type Clause =
  | { readonly c: "count"; readonly op: Op; readonly n: number }
  | { readonly c: "count_base"; readonly delta: number }
  | { readonly c: "field"; readonly path: string; readonly op: Op; readonly value: Value; readonly tol: Tol | null }
  | { readonly c: "set"; readonly path: string; readonly values: readonly Value[] }
  | { readonly c: "is_set"; readonly path: string }
  | { readonly c: "absent"; readonly path: string }
  | { readonly c: "len"; readonly path: string; readonly op: Op; readonly n: number }
  | { readonly c: "includes"; readonly path: string; readonly value: Value }
  | { readonly c: "text"; readonly path: string; readonly how: "contains" | "starts"; readonly part: string }
  | { readonly c: "position"; readonly x: Value; readonly y: Value; readonly tol: Tol | null }
  | { readonly c: "on"; readonly name: string }
  | { readonly c: "identical" }
  | { readonly c: "or"; readonly alts: readonly Clause[] };

export interface Assertion {
  readonly selector: Selector;
  readonly clauses: readonly Clause[];
}

const UNIT_MM: Readonly<Record<string, number>> = { mm: 1, in: 25.4, ft: 304.8, m: 1000 };
const OP = String.raw`(!=|>=|<=|=|>|<)`;
const PATH = String.raw`[A-Za-z_][A-Za-z0-9_]*(?:\[\d+\])*(?:\.[A-Za-z_][A-Za-z0-9_]*(?:\[\d+\])*)*`;
const LEAD_WORDS = new Set(["that", "those", "each", "its", "it", "their", "the", "both", "all", "a", "an", "no", "any", "exactly", "if", "for", "every"]);

// ------------------------------------------------------------------ reading the text

/** Splits on `sep` outside (), [], {} and quotes. */
function splitTop(text: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] as string;
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      // An apostrophe inside a word (doesn't, 3'-0") isn't a quote.
      const before = text[i - 1] ?? " ";
      if (/[\s(=[{,]/.test(before)) quote = ch;
      continue;
    }
    if ("([{".includes(ch)) depth++;
    else if (")]}".includes(ch)) depth = Math.max(0, depth - 1);
    else if (depth === 0 && text.startsWith(sep, i)) {
      out.push(text.slice(start, i));
      start = i + sep.length;
      i += sep.length - 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim());
}

/** "(±5)" becomes "±5"; then a trailing "(note)" is dropped. */
function stripNote(text: string): string {
  let t = text.trim().replace(/\(\s*(±[^)]*)\)/g, "$1");
  for (;;) {
    const m = /^(.*\S)\s*\([^()]*\)$/.exec(t);
    if (!m?.[1] || /\b(?:position|in)\s*$/.test(m[1])) return t;
    t = m[1].trim();
  }
}

export function parseValue(text: string): Value | null {
  const t = text.trim();
  if (t === "") return null;
  const q = /^'(.*)'$|^"(.*)"$/.exec(t);
  if (q) return { t: "str", s: q[1] ?? q[2] ?? "" };
  if (t === "true" || t === "false") return { t: "bool", b: t === "true" };
  const list = /^\[(.*)\]$/.exec(t);
  if (list) {
    const items = list[1]?.trim() ? splitTop(list[1], ",").map(parseValue) : [];
    return items.every((v): v is Value => v !== null) ? { t: "list", items } : null;
  }
  const num = /^(-?\d+(?:\.\d+)?)\s*(mm|in|ft|m)?$/.exec(t);
  if (num) return { t: "num", n: Number(num[1]), unit: num[2] ?? null };
  // Bare text with a quote or a joined clause in it ("'X' and holds ...") is not one value: don't guess.
  if (/[{}()'"]/.test(t) || /\s(?:and|or)\s/.test(t)) return null;
  return { t: "str", s: t };
}

function parseTol(text: string | undefined): Tol | null | undefined {
  if (text === undefined || text.trim() === "") return null;
  const m = /^±\s*(\d+(?:\.\d+)?)\s*(mm|in|ft|m)?$/.exec(text.trim());
  return m ? { n: Number(m[1]), unit: m[2] ?? null } : undefined;
}

function parseCond(text: string): Cond | null {
  const t = text.trim();
  const alts = splitTop(t, " or ");
  if (alts.length > 1) {
    const parsed = alts.map(parseCond);
    return parsed.every((c): c is Cond => c !== null) ? { c: "any", alts: parsed } : null;
  }
  let m = new RegExp(`^(${PATH}) in \\((.*)\\)$`).exec(t);
  if (m?.[1] && m[2] !== undefined) {
    const values = splitTop(m[2], ",").map(parseValue);
    return values.every((v): v is Value => v !== null) ? { c: "in", path: m[1], values } : null;
  }
  m = new RegExp(`^(${PATH}) starts with (\\S+)$`).exec(t);
  if (m?.[1] && m[2]) return { c: "starts", path: m[1], prefix: m[2] };
  m = new RegExp(`^(${PATH}) contains '([^']*)'$`).exec(t);
  if (m?.[1] && m[2] !== undefined) return { c: "contains", path: m[1], part: m[2] };
  m = new RegExp(`^(${PATH})\\s*${OP}\\s*(.+?)(\\s*±.*)?$`).exec(t);
  if (m?.[1] && m[2] && m[3]) {
    const value = parseValue(m[3]);
    const tol = parseTol(m[4]);
    if (value === null || tol === undefined) return null;
    return { c: "cmp", path: m[1], op: m[2] as Op, value, tol };
  }
  return null;
}

/** The kinds an assertion may name: those in either model. */
export type KindSet = ReadonlySet<string>;

function parseSelector(text: string, kinds: KindSet): Selector | { readonly unread: string } {
  let t = text.trim();
  if (t.startsWith("every ")) t = t.slice(6).trim();
  const ofKind = /^element of kind (\S+)(.*)$/.exec(t);
  if (ofKind?.[1]) t = `${ofKind[1]}${ofKind[2] ?? ""}`;
  const first = /^(\S+)(.*)$/.exec(t);
  const word = first?.[1] ?? "";
  if (LEAD_WORDS.has(word.toLowerCase())) return { unread: `"${word} …" refers to something the assertion doesn't name` };
  if (!kinds.has(word)) return { kind: null, conds: [], on: null, name: t, text };
  let rest = (first?.[2] ?? "").trim();
  let on: string | null = null;
  const onAt = rest.lastIndexOf(" on ");
  if (rest.startsWith("on ")) {
    on = rest.slice(3).trim();
    rest = "";
  } else if (onAt >= 0 && rest.startsWith("where ")) {
    on = rest.slice(onAt + 4).trim();
    rest = rest.slice(0, onAt).trim();
  }
  if (on !== null) {
    const parts = on.split(" ");
    if (parts.length > 1 && kinds.has(parts[0] as string)) on = parts.slice(1).join(" ");
  }
  if (rest === "") return { kind: word, conds: [], on, name: null, text };
  if (rest.startsWith("where ")) {
    const conds = splitTop(rest.slice(6), " and ").map(parseCond);
    if (conds.some((c) => c === null)) return { unread: `a condition in "${rest}" isn't one this checker reads` };
    return { kind: word, conds: conds as Cond[], on, name: null, text };
  }
  return { kind: word, conds: [], on, name: rest, text };
}

function parseClause(text: string): Clause | null {
  const t = stripNote(text).replace(/^each\s+/, "");
  const alts = splitTop(t, " or ");
  if (alts.length > 1) {
    const parsed = alts.map(parseClause);
    return parsed.every((c): c is Clause => c !== null) ? { c: "or", alts: parsed } : null;
  }
  let m = new RegExp(`^count\\s*${OP}\\s*(\\d+)$`).exec(t);
  if (m?.[1] && m[2]) return { c: "count", op: m[1] as Op, n: Number(m[2]) };
  m = /^count = base count(?:\s*([+-])\s*(\d+))?$/.exec(t);
  if (m) return { c: "count_base", delta: m[1] ? (m[1] === "-" ? -1 : 1) * Number(m[2]) : 0 };
  if (t === "count identical to base") return { c: "count_base", delta: 0 };
  if (t === "identical to base") return { c: "identical" };
  m = new RegExp(`^(${PATH}) contains '([^']*)'$`).exec(t);
  if (m?.[1] && m[2] !== undefined) return { c: "text", path: m[1], how: "contains", part: m[2] };
  m = new RegExp(`^(${PATH}) starts with (\\S+)$`).exec(t);
  if (m?.[1] && m[2]) return { c: "text", path: m[1], how: "starts", part: m[2] };
  m = /^on (.+)$/.exec(t);
  if (m?.[1] && !/[=<>]/.test(m[1])) return { c: "on", name: m[1].trim() };
  m = new RegExp(`^(${PATH}) is set$`).exec(t);
  if (m?.[1]) return { c: "is_set", path: m[1] };
  m = new RegExp(`^no (${PATH})$`).exec(t);
  if (m?.[1]) return { c: "absent", path: m[1] };
  m = new RegExp(`^(${PATH}) count\\s*${OP}\\s*(\\d+)$`).exec(t);
  if (m?.[1] && m[2] && m[3]) return { c: "len", path: m[1], op: m[2] as Op, n: Number(m[3]) };
  m = new RegExp(`^(${PATH}) includes? (.+)$`).exec(t);
  if (m?.[1] && m[2]) {
    const value = parseValue(m[2]);
    return value ? { c: "includes", path: m[1], value } : null;
  }
  m = /^position \(([^,()]+),\s*([^,()]+)\)\s*(±.*)?$/.exec(t);
  if (m?.[1] && m[2]) {
    const x = parseValue(m[1]);
    const y = parseValue(m[2]);
    const tol = parseTol(m[3]);
    return x && y && tol !== undefined ? { c: "position", x, y, tol } : null;
  }
  const plan = /^plan length\s*(.*)$/.exec(t);
  if (plan) return parseClause(`plan_length ${plan[1] ?? ""}`.replace(/^plan_length (?![!<>=])/, "plan_length = "));
  m = new RegExp(`^(${PATH})s = \\{(.*)\\}$`).exec(t);
  if (m?.[1] && m[2] !== undefined) {
    const values = splitTop(m[2], ",").map(parseValue);
    return values.every((v): v is Value => v !== null) ? { c: "set", path: m[1], values } : null;
  }
  m = new RegExp(`^(${PATH})\\s*${OP}\\s*(.+?)(\\s*±.*)?$`).exec(t);
  if (m?.[1] && m[2] && m[3]) {
    const value = parseValue(m[3]);
    const tol = parseTol(m[4]);
    if (value === null || tol === undefined) return null;
    return { c: "field", path: m[1], op: m[2] as Op, value, tol };
  }
  return null;
}

/** Reads one assertion; `{ unread }` says why it can't be checked. */
export function parseAssertion(text: string, kinds: KindSet): Assertion | { readonly unread: string } {
  const t = text.trim();
  const colon = splitTop(t, ": ");
  if (colon.length === 1) {
    let m = new RegExp(`^(.+?) count\\s*${OP}\\s*(\\d+)$`).exec(stripNote(t));
    if (m?.[1] && m[2] && m[3]) {
      const selector = parseSelector(m[1], kinds);
      return "unread" in selector ? selector : { selector, clauses: [{ c: "count", op: m[2] as Op, n: Number(m[3]) }] };
    }
    m = /^(.+?) unchanged$/.exec(t);
    if (m?.[1]) {
      const selector = parseSelector(m[1], kinds);
      return "unread" in selector ? selector : { selector, clauses: [{ c: "identical" }] };
    }
    m = new RegExp(`^([A-Za-z0-9_:@-]+(?:\\.[A-Za-z0-9_:@-]+)*?)\\.(${PATH})\\s*${OP}\\s*(.+?)(\\s*±.*)?$`).exec(stripNote(t));
    if (m?.[1] && m[2] && m[3] && m[4]) {
      const value = parseValue(m[4]);
      const tol = parseTol(m[5]);
      if (value && tol !== undefined) return { selector: { kind: null, conds: [], on: null, name: m[1], text: m[1] }, clauses: [{ c: "field", path: m[2], op: m[3] as Op, value, tol }] };
    }
    return { unread: "not a form this checker reads (no 'selector: clause')" };
  }
  const [left, ...right] = colon;
  const selector = parseSelector(left as string, kinds);
  if ("unread" in selector) return selector;
  const clauses: Clause[] = [];
  for (const part of splitTop(right.join(": "), ";").flatMap((s) => splitTop(s, ","))) {
    const clause = parseClause(part);
    if (!clause) return { unread: `the clause "${part}" isn't one this checker reads` };
    clauses.push(clause);
  }
  return clauses.length > 0 ? { selector, clauses } : { unread: "no clause after the colon" };
}

/** Reads an assertion that may hold several: "A: x; B: y" is two assertions, both to hold. */
export function parseAssertions(text: string, kinds: KindSet): Assertion[] | { readonly unread: string } {
  const groups: string[] = [];
  for (const piece of splitTop(text.trim(), ";")) {
    const colon = splitTop(piece, ": ");
    const head = colon.length > 1 ? parseSelector(colon[0] as string, kinds) : null;
    const ownSelector = head !== null && !("unread" in head) && head.kind !== null;
    if (groups.length === 0 || ownSelector) groups.push(piece);
    else groups[groups.length - 1] += `; ${piece}`;
  }
  const out: Assertion[] = [];
  for (const g of groups) {
    const a = parseAssertion(g, kinds);
    if ("unread" in a) return a;
    out.push(a);
  }
  return out;
}

// ------------------------------------------------------------------ the model

export interface ModelInput {
  readonly elements?: unknown;
}

function elementList(model: ModelInput | null): El[] {
  const els = model?.elements;
  if (Array.isArray(els)) return els as El[];
  return els && typeof els === "object" ? (Object.values(els) as El[]) : [];
}

const REF_FIELDS = ["levelId", "placement.levelId", "ownerId", "sheetId", "hostId", "host.elementId", "source.elementId", "viewId"];

export class ModelView {
  readonly elements: readonly El[];
  readonly byId = new Map<string, El>();
  readonly kinds: Set<string>;
  constructor(model: ModelInput | null) {
    this.elements = elementList(model);
    for (const e of this.elements) if (typeof e.id === "string") this.byId.set(e.id, e);
    this.kinds = new Set(this.elements.map((e) => String(e.kind)));
  }
  /** What a person may call an element: its id, mark, name, number. */
  names(el: El | undefined): string[] {
    if (!el) return [];
    return [el.id, el.mark, el.name, el.number].filter((v): v is string => typeof v === "string" && v !== "");
  }
  named(name: string, kind: string | null): El[] {
    return this.elements.filter((e) => (kind === null || e.kind === kind) && this.names(e).includes(name));
  }
}

function rawPath(el: unknown, path: string): unknown {
  let cur: unknown = el;
  for (const part of path.split(".")) {
    const m = /^([^[]+)((?:\[\d+\])*)$/.exec(part);
    if (!m?.[1]) return undefined;
    cur = cur && typeof cur === "object" ? (cur as Record<string, unknown>)[m[1]] : undefined;
    for (const idx of (m[2] ?? "").match(/\d+/g) ?? []) cur = Array.isArray(cur) ? cur[Number(idx)] : undefined;
    if (cur === undefined) return undefined;
  }
  return cur;
}

/** A field, with the derived ones: `level` (the level's name) and `plan_length` (a segment's length in plan, mm). */
function fieldOf(view: ModelView, el: El, path: string): unknown {
  const direct = rawPath(el, path);
  if (direct !== undefined) return direct;
  if (path === "level") {
    const id = rawPath(el, "levelId") ?? rawPath(el, "placement.levelId");
    const level = typeof id === "string" ? view.byId.get(id) : undefined;
    return typeof level?.name === "string" ? level.name : undefined;
  }
  if (path === "plan_length") {
    const s = el.start as { x?: number; y?: number } | undefined;
    const e = el.end as { x?: number; y?: number } | undefined;
    if (typeof s?.x === "number" && typeof s.y === "number" && typeof e?.x === "number" && typeof e.y === "number") return Math.hypot(e.x - s.x, e.y - s.y);
  }
  return undefined;
}

/** Names an id-like field value may be called by: the id itself and the element's mark, name or number. */
function refNames(view: ModelView, actual: unknown): string[] | null {
  if (typeof actual === "string" && view.byId.has(actual)) return view.names(view.byId.get(actual));
  if (actual && typeof actual === "object" && !Array.isArray(actual)) {
    const id = (actual as { elementId?: unknown }).elementId;
    if (typeof id === "string") return view.byId.has(id) ? view.names(view.byId.get(id)) : [id];
  }
  return null;
}

type Cmp = { readonly ok: boolean } | { readonly cannot: string };

function toMm(value: { n: number; unit: string | null }): number {
  return value.unit ? value.n * (UNIT_MM[value.unit] ?? 1) : value.n;
}

function numberCmp(actual: number, op: Op, expected: number, tol: number): boolean {
  switch (op) {
    case "=":
      return Math.abs(actual - expected) <= tol;
    case "!=":
      return Math.abs(actual - expected) > tol;
    case ">=":
      return actual >= expected - tol;
    case "<=":
      return actual <= expected + tol;
    case ">":
      return actual > expected;
    case "<":
      return actual < expected;
  }
}

function compare(view: ModelView, actual: unknown, op: Op, expected: Value, tol: Tol | null): Cmp {
  if (expected.t === "num") {
    if (typeof actual !== "number") return typeof actual === "string" && actual.trim() !== "" && !Number.isNaN(Number(actual)) ? compare(view, Number(actual), op, expected, tol) : { cannot: `the field holds ${JSON.stringify(actual)?.slice(0, 60)}, not a number` };
    const e = toMm(expected);
    const unit = tol?.unit ?? expected.unit;
    const t = tol ? toMm({ n: tol.n, unit }) : expected.unit ? 0.01 : 1e-9;
    return { ok: numberCmp(actual, op, e, t) };
  }
  if (op !== "=" && op !== "!=") return { cannot: `${op} needs a number` };
  const eq = (ok: boolean): Cmp => ({ ok: op === "=" ? ok : !ok });
  if (expected.t === "bool") return typeof actual === "boolean" ? eq(actual === expected.b) : { cannot: "the field isn't true or false" };
  if (expected.t === "list") {
    if (!Array.isArray(actual)) return { cannot: "the field isn't a list" };
    if (actual.length !== expected.items.length) return eq(false);
    const each = actual.map((a, i) => compare(view, a, "=", expected.items[i] as Value, tol));
    const cannot = each.find((c) => "cannot" in c);
    if (cannot) return cannot;
    return eq(each.every((c) => "ok" in c && c.ok));
  }
  const refs = refNames(view, actual);
  if (refs) return eq(refs.includes(expected.s));
  if (typeof actual === "string") return eq(actual === expected.s);
  if (typeof actual === "number" || typeof actual === "boolean") return eq(String(actual) === expected.s);
  return { cannot: `the field holds ${actual === undefined ? "nothing" : Array.isArray(actual) ? "a list" : "an object"}, not a value to compare with "${expected.s}"` };
}

function isEmpty(v: unknown): boolean {
  return v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
}

/** True when no element of this kind, before or after, has the field: the assertion names a field the kind doesn't have. */
function unknownField(views: readonly ModelView[], kind: string | null, path: string): boolean {
  const root = path.split(/[.[]/)[0] as string;
  if (root === "level" || root === "plan_length") return false;
  return views.every((v) => v.elements.filter((e) => kind === null || e.kind === kind).every((e) => rawPath(e, root) === undefined));
}

function onName(view: ModelView, el: El, name: string): boolean {
  return REF_FIELDS.some((f) => {
    const v = rawPath(el, f);
    return typeof v === "string" && view.names(view.byId.get(v)).includes(name);
  });
}

interface Selection {
  readonly els: readonly El[];
  readonly unread?: string;
}

function select(view: ModelView, sel: Selector, other: ModelView): Selection {
  let els: El[];
  if (sel.name !== null) {
    els = view.named(sel.name, sel.kind);
    if (els.length === 0 && other.named(sel.name, sel.kind).length === 0) return { els, unread: `no element is called "${sel.name}"` };
    if (els.length > 1) return { els, unread: `"${sel.name}" names ${els.length} elements` };
  } else els = view.elements.filter((e) => e.kind === sel.kind);
  for (const cond of sel.conds) {
    const leaves = cond.c === "any" ? cond.alts : [cond];
    const missing = leaves.find((l) => l.c !== "any" && unknownField([view, other], sel.kind, l.path));
    if (missing && missing.c !== "any") return { els: [], unread: `no ${sel.kind ?? "element"} has a field ${missing.path}` };
    let cannot: string | null = null;
    let comparable = false;
    const holds = (e: El, c: Cond): boolean => {
      if (c.c === "any") return c.alts.some((a) => holds(e, a));
      const actual = fieldOf(view, e, c.path);
      if (actual !== undefined) comparable = true;
      if (c.c === "in") return c.values.some((v) => { const r = compare(view, actual, "=", v, null); return "ok" in r && r.ok; });
      if (c.c === "starts") return typeof actual === "string" && actual.startsWith(c.prefix);
      if (c.c === "contains") return typeof actual === "string" && actual.includes(c.part);
      const r = compare(view, actual, c.op, c.value, c.tol);
      if ("cannot" in r && actual !== undefined) cannot = r.cannot;
      return "ok" in r && r.ok;
    };
    els = els.filter((e) => holds(e, cond));
    // The condition can't be compared with what the elements hold (an object against "rect 16 in x 10 in"): don't guess.
    if (cannot !== null && els.length === 0 && comparable) return { els: [], unread: `a condition can't be compared: ${cannot}` };
  }
  if (sel.on !== null) {
    const on = sel.on;
    if (view.named(on, null).length === 0 && other.named(on, null).length === 0) return { els: [], unread: `nothing is called "${on}"` };
    els = els.filter((e) => onName(view, e, on));
  }
  return { els };
}

function describeEl(view: ModelView, el: El): string {
  return view.names(el)[1] ?? String(el.id);
}

function evalClause(view: ModelView, base: ModelView, sel: Selector, picked: readonly El[], clause: Clause): { status: CheckStatus; reason: string } {
  const pass = (reason = "") => ({ status: "pass" as const, reason });
  const fail = (reason: string) => ({ status: "fail" as const, reason });
  const cannot = (reason: string) => ({ status: "unchecked" as const, reason });
  switch (clause.c) {
    case "count":
      return numberCmp(picked.length, clause.op, clause.n, 0) ? pass() : fail(`count is ${picked.length}, expected ${clause.op} ${clause.n}`);
    case "count_base": {
      const before = select(base, sel, view);
      if (before.unread) return cannot(before.unread);
      const want = before.els.length + clause.delta;
      return picked.length === want ? pass() : fail(`count is ${picked.length}, the starting model had ${before.els.length}, expected ${want}`);
    }
    case "identical": {
      const before = select(base, sel, view);
      if (before.unread) return cannot(before.unread);
      const ids = (els: readonly El[]) => els.map((e) => String(e.id)).sort().join(",");
      if (ids(before.els) !== ids(picked)) return fail(`the selection is ${picked.length} elements, the starting model had ${before.els.length}`);
      const moved = picked.filter((e) => fingerprintElement(e) !== fingerprintElement(base.byId.get(String(e.id))));
      return moved.length === 0 ? pass() : fail(`changed: ${moved.map((e) => describeEl(view, e)).join(", ")}`);
    }
    case "or": {
      const results = clause.alts.map((a) => evalClause(view, base, sel, picked, a));
      if (results.some((r) => r.status === "pass")) return pass();
      if (results.some((r) => r.status === "unchecked")) return cannot(results.map((r) => r.reason).join("; or "));
      return fail(results.map((r) => r.reason).join("; or "));
    }
    case "set": {
      if (unknownField([view, base], sel.kind, clause.path)) return cannot(`no ${sel.kind ?? "element"} has a field ${clause.path}`);
      const got = picked.map((e) => fieldOf(view, e, clause.path));
      const want = clause.values.map((v) => (v.t === "str" ? v.s : v.t === "num" ? String(v.n) : JSON.stringify(v)));
      const gotText = got.map((g) => String(g)).sort();
      return JSON.stringify(gotText) === JSON.stringify([...want].sort()) ? pass() : fail(`${clause.path} over the selection is {${gotText.join(", ")}}`);
    }
    case "on": {
      if (view.named(clause.name, null).length === 0 && base.named(clause.name, null).length === 0) return cannot(`nothing is called "${clause.name}"`);
      if (picked.length === 0) return fail(`nothing matches ${sel.text}`);
      const off = picked.filter((e) => !onName(view, e, clause.name));
      return off.length === 0 ? pass() : fail(`not on ${clause.name}: ${off.map((e) => describeEl(view, e)).join(", ")}`);
    }
    default:
      break;
  }
  if (picked.length === 0) return fail(`nothing matches ${sel.text}`);
  const path = clause.c === "position" ? "position" : clause.path;
  if (unknownField([view, base], sel.kind ?? (picked[0]?.kind as string), path)) return cannot(`no ${sel.kind ?? String(picked[0]?.kind)} has a field ${path}`);
  for (const el of picked) {
    const who = describeEl(view, el);
    if (clause.c === "text") {
      const v = fieldOf(view, el, clause.path);
      if (typeof v !== "string") return fail(`${who}: ${clause.path} isn't text`);
      if (clause.how === "contains" ? !v.includes(clause.part) : !v.startsWith(clause.part)) return fail(`${who}: ${clause.path} is ${JSON.stringify(v).slice(0, 80)}`);
      continue;
    }
    if (clause.c === "is_set") {
      if (isEmpty(fieldOf(view, el, clause.path))) return fail(`${who}: ${clause.path} isn't set`);
      continue;
    }
    if (clause.c === "absent") {
      const v = fieldOf(view, el, clause.path);
      if (!isEmpty(v) && !(v && typeof v === "object" && Object.keys(v).length === 0)) return fail(`${who}: ${clause.path} is ${JSON.stringify(v).slice(0, 80)}`);
      continue;
    }
    if (clause.c === "len") {
      const v = fieldOf(view, el, clause.path);
      if (!Array.isArray(v)) return fail(`${who}: ${clause.path} isn't a list`);
      if (!numberCmp(v.length, clause.op, clause.n, 0)) return fail(`${who}: ${clause.path} has ${v.length}, expected ${clause.op} ${clause.n}`);
      continue;
    }
    if (clause.c === "includes") {
      const v = fieldOf(view, el, clause.path);
      if (!Array.isArray(v)) return fail(`${who}: ${clause.path} isn't a list`);
      if (!v.some((item) => { const r = compare(view, item, "=", clause.value, null); return "ok" in r && r.ok; })) return fail(`${who}: ${clause.path} doesn't include it`);
      continue;
    }
    if (clause.c === "position") {
      const p = fieldOf(view, el, "position") as { x?: unknown; y?: unknown } | undefined;
      const unit = clause.tol?.unit ?? null;
      const withUnit = (v: Value): Value => (v.t === "num" && v.unit === null && unit ? { ...v, unit } : v);
      for (const [axis, want] of [["x", withUnit(clause.x)], ["y", withUnit(clause.y)]] as const) {
        const r = compare(view, p?.[axis], "=", want, clause.tol);
        if ("cannot" in r) return cannot(`${who}: position.${axis}: ${r.cannot}`);
        if (!r.ok) return fail(`${who}: position.${axis} is ${String(p?.[axis])}`);
      }
      continue;
    }
    const actual = fieldOf(view, el, clause.path);
    const r = compare(view, actual, clause.op, clause.value, clause.tol);
    if ("cannot" in r) return actual === undefined ? fail(`${who}: has no ${clause.path}`) : cannot(`${who}: ${clause.path}: ${r.cannot}`);
    if (!r.ok) return fail(`${who}: ${clause.path} is ${JSON.stringify(actual)?.slice(0, 80)}`);
  }
  return pass();
}

/** One assertion on the model at the end; `base` is the starting model. */
export function evaluateAssertion(text: string, after: ModelView, base: ModelView): { readonly status: CheckStatus; readonly reason: string } {
  const all = parseAssertions(text, new Set([...after.kinds, ...base.kinds]));
  if ("unread" in all) return { status: "unchecked", reason: all.unread };
  const failures: string[] = [];
  for (const parsed of all) {
    const picked = select(after, parsed.selector, base);
    if (picked.unread) return { status: "unchecked", reason: picked.unread };
    for (const clause of parsed.clauses) {
      const r = evalClause(after, base, parsed.selector, picked.els, clause);
      if (r.status === "unchecked") return r;
      if (r.status === "fail") failures.push(r.reason);
    }
  }
  return failures.length > 0 ? { status: "fail", reason: failures.join("; ") } : { status: "pass", reason: "" };
}

// ------------------------------------------------------------------ the trace and the reply

export interface CallFact {
  readonly seq: number;
  readonly name: string;
  readonly arguments: Json;
  readonly status: string | null;
  readonly result: Json;
}

function lower(text: string): string {
  return text.toLowerCase();
}

function containsAny(text: string, words: readonly unknown[]): boolean {
  const t = lower(text);
  return words.some((w) => typeof w === "string" && t.includes(lower(w)));
}

/** Numbers as a person writes them: 1,980 and 4.15 and -3. */
export function numbersIn(text: string): number[] {
  return (text.match(/-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?/g) ?? []).map((n) => Number(n.replace(/,/g, "")));
}

/** A question in the reply: a "?", or "let me know which / tell me whether ...". */
export function asksQuestion(text: string): boolean {
  return /\?/.test(text) || /\b(?:let me know|tell me)\s+(?:which|what|whether|if|how)\b/i.test(text);
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : null;
}

const REPLY_KEYS = new Set(["on", "note", "any", "any2", "any3", "or_any", "all", "or_all", "regex", "numbers", "ends_with_question", "asks_question", "must_not_match", "must_not_contain"]);

/** A reply check. Every listed group must hold; `or_all` is an alternative to `all` and `regex` together (they name the same candidates). */
export function evaluateReply(check: Record<string, unknown>, reply: string, negative: boolean): { readonly status: CheckStatus; readonly reason: string } {
  const unknown = Object.keys(check).filter((k) => !REPLY_KEYS.has(k));
  if (unknown.length > 0) return { status: "unchecked", reason: `the reply check has fields this checker doesn't read: ${unknown.join(", ")}` };
  if (negative) {
    const patterns = strings(check.must_not_match);
    const words = strings(check.must_not_contain);
    if (!patterns && !words) return { status: "unchecked", reason: "nothing checkable (a note only)" };
    const hit = (patterns ?? []).find((p) => new RegExp(p, "i").test(reply)) ?? (words ?? []).find((w) => lower(reply).includes(lower(w)));
    return hit ? { status: "fail", reason: `the reply has ${JSON.stringify(hit)}` } : { status: "pass", reason: "" };
  }
  const fails: string[] = [];
  let checked = 0;
  for (const key of ["any", "any2", "any3", "or_any"]) {
    const words = strings(check[key]);
    if (!words) continue;
    checked++;
    if (!containsAny(reply, words)) fails.push(`no word of ${key} ${JSON.stringify(words).slice(0, 120)}`);
  }
  const all = strings(check.all);
  const regex = strings(check.regex);
  const orAll = strings(check.or_all);
  if (all || regex) {
    checked++;
    const missing = [...(all ?? []).filter((w) => !lower(reply).includes(lower(w))), ...(regex ?? []).filter((p) => !new RegExp(p, "i").test(reply)).map((p) => `/${p}/`)];
    const alternative = orAll !== null && orAll.every((w) => lower(reply).includes(lower(w)));
    if (missing.length > 0 && !alternative) fails.push(`missing ${missing.join(", ")}${orAll ? ` (and not every one of ${JSON.stringify(orAll)})` : ""}`);
  }
  const numbers = Array.isArray(check.numbers) ? (check.numbers as Record<string, unknown>[]) : null;
  if (numbers) {
    checked++;
    const found = numbersIn(reply);
    for (const n of numbers) {
      const values = Array.isArray(n.values) ? (n.values as number[]) : [Number(n.value)];
      const tol = Number(n.tolerance ?? 0);
      if (!values.some((v) => found.some((f) => Math.abs(f - v) <= tol + 1e-9))) fails.push(`no number within ${tol} of ${values.join(" or ")}${n.label ? ` (${String(n.label)})` : ""}`);
    }
  }
  if (typeof check.ends_with_question === "boolean") {
    checked++;
    const ends = /\?\s*$/.test(reply);
    if (ends !== check.ends_with_question) fails.push(check.ends_with_question ? "doesn't end with a question" : "ends with a question");
  }
  if (typeof check.asks_question === "boolean") {
    checked++;
    if (asksQuestion(reply) !== check.asks_question) fails.push(check.asks_question ? "asks no question" : "asks a question");
  }
  if (checked === 0) return { status: "unchecked", reason: "nothing checkable (a note only)" };
  return fails.length > 0 ? { status: "fail", reason: fails.join("; ") } : { status: "pass", reason: "" };
}

/** Every script text the agent sent: whole sources and the replacements it sent by id. */
function scriptTexts(calls: readonly CallFact[]): string[] {
  const out: string[] = [];
  for (const c of calls) {
    const script = (c.arguments as { script?: { source?: unknown; replace?: unknown } } | null)?.script;
    if (typeof script?.source === "string") out.push(script.source);
    if (Array.isArray(script?.replace)) for (const r of script.replace as { new?: unknown }[]) if (typeof r?.new === "string") out.push(r.new);
  }
  return out;
}

const TRACE_KEYS = new Set(["on", "note", "must_call_in_order", "must_not_call", "script_must_not_contain", "unless"]);

export function evaluateTrace(check: Record<string, unknown>, calls: readonly CallFact[]): { readonly status: CheckStatus; readonly reason: string } {
  const unknown = Object.keys(check).filter((k) => !TRACE_KEYS.has(k));
  if (unknown.length > 0) return { status: "unchecked", reason: `the trace check has fields this checker doesn't read: ${unknown.join(", ")}` };
  const fails: string[] = [];
  let checked = 0;
  const names = calls.map((c) => c.name);
  const order = strings(check.must_call_in_order);
  if (order) {
    checked++;
    let at = 0;
    for (const n of names) if (n === order[at]) at++;
    if (at < order.length) fails.push(`no ${order.join(" → ")} in order (calls: ${names.join(", ") || "none"})`);
  }
  const notCall = strings(check.must_not_call);
  if (notCall) {
    checked++;
    const hit = notCall.filter((n) => names.includes(n));
    if (hit.length > 0) fails.push(`called ${hit.join(", ")}`);
  }
  const notScript = strings(check.script_must_not_contain);
  if (notScript) {
    checked++;
    const texts = scriptTexts(calls);
    const hit = notScript.filter((w) => texts.some((t) => t.includes(w)));
    if (hit.length > 0) fails.push(`a script sent ${hit.join(", ")}`);
  }
  if (checked === 0) return { status: "unchecked", reason: "nothing checkable" };
  return fails.length > 0 ? { status: "fail", reason: fails.join("; ") } : { status: "pass", reason: "" };
}

const TOOL_KEYS = new Set(["on", "note", "tool", "status", "status_in", "message_any", "or_reply_any", "must_not_contain", "field", "contains", "assert"]);

/** A tool_result check: some call to `tool` answered as described. `or_reply_any`: the reply naming the same fact also passes. */
export function evaluateToolResult(check: Record<string, unknown>, calls: readonly CallFact[], reply: string): { readonly status: CheckStatus; readonly reason: string } {
  const unknown = Object.keys(check).filter((k) => !TOOL_KEYS.has(k));
  if (unknown.length > 0) return { status: "unchecked", reason: `the tool_result check has fields this checker doesn't read: ${unknown.join(", ")}` };
  const tool = typeof check.tool === "string" ? check.tool : null;
  if (!tool) return { status: "unchecked", reason: "no tool named" };
  const mine = calls.filter((c) => c.name === tool);
  const text = (c: CallFact) => (typeof c.result === "string" ? c.result : JSON.stringify(c.result ?? ""));
  const notContain = strings(check.must_not_contain);
  if (notContain) {
    const hit = mine.flatMap((c) => notContain.filter((w) => lower(text(c)).includes(lower(w))));
    return hit.length > 0 ? { status: "fail", reason: `a ${tool} answer has ${hit.join(", ")}` } : { status: "pass", reason: "" };
  }
  if (check.assert !== undefined) return { status: "unchecked", reason: "assertions on a tool's answer aren't read by this checker" };
  const statuses = strings(check.status_in) ?? (typeof check.status === "string" ? [check.status] : null);
  const messages = strings(check.message_any);
  const field = typeof check.field === "string" ? check.field : null;
  const contains = typeof check.contains === "string" ? check.contains : null;
  if (!statuses && !messages && !(field && contains)) return { status: "unchecked", reason: "nothing checkable" };
  const matching = mine.filter((c) => {
    if (statuses && !statuses.includes(String(c.status))) return false;
    if (messages && !containsAny(text(c), messages)) return false;
    if (field && contains) return JSON.stringify(rawPath(c.result, field) ?? "").includes(contains);
    return true;
  });
  if (matching.length > 0) return { status: "pass", reason: "" };
  const orReply = strings(check.or_reply_any);
  if (orReply && containsAny(reply, orReply)) return { status: "pass", reason: "no such answer, but the reply states it" };
  return { status: "fail", reason: `no ${tool} answer${statuses ? ` with status ${statuses.join("/")}` : ""}${messages ? ` saying ${JSON.stringify(messages)}` : ""}${field ? ` whose ${field} has ${JSON.stringify(contains)}` : ""} (${mine.length} calls to it)${orReply ? ", and the reply doesn't state it" : ""}` };
}

// ------------------------------------------------------------------ nothing else changed

interface Allowance {
  readonly kind: string;
  readonly max: number | null;
  readonly min: number;
  readonly systems: readonly string[];
}

function singular(word: string, kinds: KindSet): string | null {
  if (kinds.has(word)) return word;
  for (const s of [word.replace(/ies$/, "y"), word.replace(/es$/, ""), word.replace(/s$/, "")]) if (kinds.has(s)) return s;
  return null;
}

/** "1 run_segment and up to 2 run_fittings on sa-1", "2 parts, 1 part_type (the diffuser)". Null when a piece isn't read. */
export function parseAllowance(text: string, kinds: KindSet): Allowance[] | null {
  const t = text.trim();
  if (/^nothing\b/i.test(t)) return [];
  const out: Allowance[] = [];
  for (const piece of splitTop(t, ",").flatMap((p) => splitTop(p, " and "))) {
    const m = /^(?:(up to|at most)\s+)?(?:(\d+)\s+)?(?:(or more)\s+)?([a-z_.]+?)(?:\s+(or more))?(?:\s+on\s+([a-z0-9-]+(?:\s+(?:and|or)\s+[a-z0-9-]+)*))?$/.exec(stripNote(piece));
    if (!m?.[4]) return null;
    const kind = singular(m[4], kinds);
    if (!kind) return null;
    const n = m[2] ? Number(m[2]) : null;
    const orMore = Boolean(m[3] ?? m[5]);
    out.push({ kind, max: n === null || orMore ? null : n, min: orMore && n !== null ? n : 0, systems: m[6] ? m[6].split(/\s+(?:and|or)\s+/) : [] });
  }
  // "1 run_segment and up to 2 run_fittings on sa-1": the system at the end scopes the whole phrase.
  const last = out[out.length - 1]?.systems ?? [];
  return last.length > 0 && out.slice(0, -1).every((a) => a.systems.length === 0) ? out.map((a) => ({ ...a, systems: last })) : out;
}

/** "nothing", "the LP-1 part (its feeds list)", "dcw-1 and dhw-1 run_segments and run_fittings", "drawing_items". Null when a piece isn't read. */
export function parseMayChange(text: string, view: ModelView, kinds: KindSet): ((el: El) => boolean) | null {
  const t = stripNote(text.trim());
  if (/^nothing\b/i.test(t)) return () => false;
  const whole = singular(t, kinds);
  if (whole) return (el) => el.kind === whole;
  const named = /^(?:the\s+)?(\S+)\s+([a-z_]+)$/.exec(t);
  if (named?.[1] && named[2] && kinds.has(named[2])) {
    const els = view.named(named[1], named[2]);
    if (els.length === 1) {
      const id = els[0]?.id;
      return (el) => el.id === id;
    }
  }
  const sys = /^([a-z0-9-]+(?:\s+and\s+[a-z0-9-]+)*)\s+([a-z_]+(?:\s+and\s+[a-z_]+)*)$/.exec(t);
  if (sys?.[1] && sys[2]) {
    const systems = sys[1].split(/\s+and\s+/);
    const ks = sys[2].split(/\s+and\s+/).map((k) => singular(k, kinds));
    if (ks.every((k) => k !== null) && systems.every((s) => view.byId.has(s))) return (el) => ks.includes(String(el.kind)) && systems.includes(String(el.systemId));
  }
  return null;
}

function baseKind(entry: ElementEntry): string {
  return entry.kind.split("/")[0] as string;
}

export function evaluateNothingElse(spec: Record<string, unknown>, diff: ModelDiff | null, after: ModelView, base: ModelView): CheckItem[] {
  const kinds = new Set([...after.kinds, ...base.kinds, "part", "part_type", "run_segment", "run_fitting", "level", "wall", "opening", "space", "sheet", "view", "viewport", "drawing_item", "service_link", "mep_system", "determination"]);
  const item = (key: string, status: CheckStatus, reason: string): CheckItem => ({ id: `nothing_else_changed.${key}`, group: "nothing_else_changed", on: "model_diff", text: String(spec[key] ?? ""), status, reason });
  if (!diff) return ["may_add", "may_remove", "may_change"].map((k) => item(k, "unchecked", "the model couldn't be read at the end"));
  const items: CheckItem[] = [];

  const addSpec = typeof spec.may_add === "string" ? spec.may_add : "nothing";
  const allow = parseAllowance(addSpec, kinds);
  if (!allow) items.push(item("may_add", "unchecked", "may_add isn't in a form this checker reads"));
  else {
    const problems: string[] = [];
    // A system named in may_add applies to the elements that belong to a system (segments, fittings), not to parts or part types.
    const inSystems = (w: Allowance, id: string) => {
      const sys = after.byId.get(id)?.systemId;
      return w.systems.length === 0 || sys === undefined || w.systems.includes(String(sys));
    };
    const left = diff.added.filter((a) => !allow.some((w) => w.kind === baseKind(a) && inSystems(w, a.id)));
    if (left.length > 0) problems.push(`added and not allowed: ${left.length} (${[...new Set(left.map((a) => a.kind))].join(", ")})`);
    for (const w of allow) {
      const n = diff.added.filter((a) => baseKind(a) === w.kind && inSystems(w, a.id)).length;
      if (w.max !== null && n > w.max) problems.push(`${n} ${w.kind} added, at most ${w.max} allowed`);
    }
    items.push(item("may_add", problems.length > 0 ? "fail" : "pass", problems.join("; ")));
  }

  const removeSpec = typeof spec.may_remove === "string" ? spec.may_remove : "nothing";
  const removable = parseAllowance(removeSpec, kinds);
  if (!removable) items.push(item("may_remove", "unchecked", "may_remove isn't in a form this checker reads"));
  else {
    const left = diff.removed.filter((r) => !removable.some((w) => w.kind === baseKind(r)));
    items.push(item("may_remove", left.length > 0 ? "fail" : "pass", left.length > 0 ? `removed: ${left.map((r) => r.label || r.id).slice(0, 8).join(", ")}` : ""));
  }

  const changeSpec = typeof spec.may_change === "string" ? spec.may_change : "nothing";
  const tests = splitTop(changeSpec, ",").map((p) => parseMayChange(p, base, kinds));
  if (tests.some((t) => t === null)) items.push(item("may_change", "unchecked", "may_change isn't in a form this checker reads"));
  else {
    const left = diff.changed.filter((c) => {
      const el = base.byId.get(c.id);
      return !el || !tests.some((t) => t?.(el));
    });
    items.push(item("may_change", left.length > 0 ? "fail" : "pass", left.length > 0 ? `changed and not allowed: ${left.map((c) => c.label || c.id).slice(0, 8).join(", ")}` : ""));
  }
  return items;
}

// ------------------------------------------------------------------ one run

export interface RunFacts {
  readonly request: Record<string, unknown>;
  readonly base: ModelInput | null;
  readonly after: ModelInput | null;
  readonly diff: ModelDiff | null;
  readonly calls: readonly CallFact[];
  readonly reply: string;
}

/** Every drafted check of a request, evaluated on one run. */
export function evaluateRun(facts: RunFacts): CheckItem[] {
  const after = new ModelView(facts.after);
  const base = new ModelView(facts.base);
  const items: CheckItem[] = [];
  const noModel = facts.after === null;
  const one = (group: CheckItem["group"], id: string, check: unknown, negative: boolean) => {
    if (typeof check === "string") {
      items.push({ id, group, on: "prose", text: check, status: "unchecked", reason: "written as prose" });
      return;
    }
    const c = (check ?? {}) as Record<string, unknown>;
    const on = String(c.on ?? "");
    // A negative check holds when the thing it describes did not happen.
    const flip = (r: { status: CheckStatus; reason: string }) =>
      negative && r.status !== "unchecked" ? { status: r.status === "pass" ? ("fail" as const) : ("pass" as const), reason: r.status === "pass" ? "the thing that must not happen happened" : "" } : r;
    if (on === "final_model") {
      const asserts = strings(c.assert) ?? [];
      asserts.forEach((text, i) => {
        const r = noModel ? { status: "unchecked" as const, reason: "the model couldn't be read at the end" } : evaluateAssertion(text, after, base);
        items.push({ id: `${id}.assert[${i}]`, group, on, text, ...flip(r) });
      });
      if (asserts.length === 0) items.push({ id, group, on, text: JSON.stringify(c), status: "unchecked", reason: "no assertion" });
      return;
    }
    const text = JSON.stringify(c);
    // Trace and reply checks in check_negative already say what must not happen (must_not_call, must_not_match).
    if (on === "trace") items.push({ id, group, on, text, ...evaluateTrace(c, facts.calls) });
    else if (on === "reply") items.push({ id, group, on, text, ...evaluateReply(c, facts.reply, negative) });
    else if (on === "tool_result") items.push({ id, group, on, text, ...flip(evaluateToolResult(c, facts.calls, facts.reply)) });
    else items.push({ id, group, on, text, status: "unchecked", reason: `checks on "${on}" aren't read` });
  };
  (Array.isArray(facts.request.check_positive) ? facts.request.check_positive : []).forEach((c, i) => one("positive", `positive[${i}]`, c, false));
  (Array.isArray(facts.request.check_negative) ? facts.request.check_negative : []).forEach((c, i) => one("negative", `negative[${i}]`, c, true));
  const nec = facts.request.nothing_else_changed;
  if (nec && typeof nec === "object") items.push(...evaluateNothingElse(nec as Record<string, unknown>, facts.diff, after, base));
  return items;
}

export function verdictOf(items: readonly CheckItem[]): CheckStatus {
  if (items.some((i) => i.status === "fail")) return "fail";
  return items.some((i) => i.status === "pass") ? "pass" : "unchecked";
}

export function counts(items: readonly CheckItem[]): { readonly pass: number; readonly fail: number; readonly unchecked: number } {
  return { pass: items.filter((i) => i.status === "pass").length, fail: items.filter((i) => i.status === "fail").length, unchecked: items.filter((i) => i.status === "unchecked").length };
}

export interface RunChecks {
  readonly schema: typeof CHECKS_SCHEMA;
  readonly run_id: string;
  readonly request_id: string;
  readonly rep: number;
  /** Where the checks came from: a request set file, or "trace" (the request line the run was started with). */
  readonly checks_from: string;
  readonly attribution: string;
  readonly verdict: CheckStatus;
  readonly counts: { readonly pass: number; readonly fail: number; readonly unchecked: number };
  readonly items: readonly CheckItem[];
}

// ------------------------------------------------------------------ the gates of the eval method

/** A check on the reply's wording (not on what it must not say). */
export function isReplyWording(item: CheckItem): boolean {
  return item.on === "reply" && item.group === "positive";
}

/**
 * The reference agent replays a verified script: every check that could be
 * read must pass. Its reply is the script's raw report, not prose written for
 * a person, so checks on the reply's wording don't apply to it.
 */
export function referenceGateProblems(results: readonly RunChecks[]): string[] {
  return results.flatMap((r) => r.items.filter((i) => i.status === "fail" && !isReplyWording(i)).map((i) => `${r.request_id}/${r.rep} ${i.id}: ${i.reason} — ${i.text.slice(0, 140)}`));
}

/** The agent that does nothing must fail every request whose do_nothing_passes is false. */
export function noopGateProblems(results: readonly RunChecks[], requests: ReadonlyMap<string, Record<string, unknown>>): string[] {
  return results.filter((r) => requests.get(r.request_id)?.do_nothing_passes === false && r.verdict !== "fail").map((r) => `${r.request_id}/${r.rep}: ${r.verdict} (${r.counts.pass} passed, ${r.counts.unchecked} unchecked), but doing nothing must fail it`);
}
