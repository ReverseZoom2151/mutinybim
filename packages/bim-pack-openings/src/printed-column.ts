/**
 * Idea 309, first step: a printed schedule as a second reviewer for a rule. A script gives one printed column (the mark
 * and the printed value of each door, as read off an issued schedule) and names the rule it checks against. Each printed
 * row is joined to the model's door with the same mark, the rule's verdict on that door is read, and every disagreement
 * is classed: a model error, a rule error or a design question.
 *
 * The built-in width check runs directly. Other columns accept explicitly sourced verdicts. The width verdict
 * is the rule's own (`exitWidthVerdict`, the same lookup and comparison the rule runs), and the printed width is held to
 * the same exit table row. Nothing here is a code value: the minimum widths come from the exit table saved in the model,
 * and the tolerance for "the same width" is the caller's.
 *
 * A class is proposed only where the facts decide it: a model width that isn't the printed width is a model error; a
 * printed width the rule itself flags is a design question. A rule error (the table row is wrong for this door) is a
 * person's call, given in `calls`, which also overrides any proposal. Every row says which it is.
 */
import { lengthText, parseLengthText, unitSystemOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { doorOf } from "./door-facts";
import { exitWidthVerdict } from "./rules/exit";
import { RULE_IDS } from "./ids";

/** The rules a printed column can be joined to, and what the printed value is. */
export const PRINTED_COLUMN_RULES = { [RULE_IDS.exitClearWidth]: "door width" } as const;
export type PrintedColumnRule = keyof typeof PRINTED_COLUMN_RULES;

export const DISAGREEMENT_CLASSES = ["model", "rule", "design"] as const;
export type DisagreementClass = (typeof DISAGREEMENT_CLASSES)[number];

export interface PrintedRow {
  readonly mark: string;
  /** The value as printed, with its unit: `900 mm`, `3'-0"`. A bare number doesn't read. */
  readonly value: string;
}

/** A person's class for one disagreement, with their reason. */
export interface DisagreementCall {
  readonly mark: string;
  readonly class: DisagreementClass;
  readonly why: string;
}

export interface SuppliedVerdict {
  readonly elementId: string;
  readonly modelValue: string;
  readonly printedValue: string;
  readonly modelVerdict: "passes" | "fails" | null;
  readonly printedVerdict: "passes" | "fails" | null;
}

export interface PrintedColumnInput {
  /** For another rule, give its source and both verdicts. Use tolerance "exact" for the formatted text. */
  readonly supplied?: { readonly source: string; readonly verdicts: readonly SuppliedVerdict[] };
  readonly rule: string;
  /** Where the printed values come from: the sheet, schedule and issue. */
  readonly source: string;
  /** The printed column's heading. */
  readonly column: string;
  readonly rows: readonly PrintedRow[];
  /** How far apart a model width and a printed width may be and still be the same width, with its unit. */
  readonly tolerance: string;
  readonly calls?: readonly DisagreementCall[];
}

export type JoinStatus = "agree" | "disagree" | "not_checked" | "unreadable" | "unprinted" | "unmodelled" | "ambiguous";

export interface JoinedClass {
  readonly value: DisagreementClass;
  /** "proposed" when the facts decide it; "person" when a call gave it. */
  readonly by: "proposed" | "person";
  readonly why: string;
}

export interface JoinRow {
  readonly mark: string;
  readonly status: JoinStatus;
  readonly elementIds: readonly string[];
  /** The printed value as given; null for a door the printed column doesn't list. */
  readonly printed: string | null;
  /** The printed value and the model's, as lengths in the model's units; null when there is none or it doesn't read. */
  readonly printedLength: string | null;
  readonly modelValue?: string;
  readonly modelLength: string | null;
  /** The rule's verdict on the model's door, and the same rule held to the printed value; null when it doesn't apply. */
  readonly modelVerdict: "passes" | "fails" | null;
  readonly printedVerdict: "passes" | "fails" | null;
  /** Only on a disagreement. */
  readonly class?: JoinedClass;
  readonly why: string;
}

export interface PrintedColumnJoin {
  readonly rule: string;
  readonly verdictSource?: string;
  readonly printedValue: string;
  readonly source: string;
  readonly column: string;
  readonly tolerance: string;
  readonly counts: Readonly<Record<JoinStatus, number>>;
  /** Disagreements by class. */
  readonly classes: Readonly<Record<DisagreementClass, number>>;
  readonly rows: readonly JoinRow[];
  readonly notes: readonly string[];
}

export type PrintedColumnResult = PrintedColumnJoin | { readonly refused: string };

/** A mark as joined: trimmed, inner runs of white space made one. Case is kept: D1 and d1 are different marks. */
const markKey = (mark: string): string => mark.trim().replace(/\s+/g, " ");

/** A length that names its unit, in mm; null for a bare number (it would read as mm in a metric model, feet otherwise). */
function writtenLength(text: string): number | null {
  const metric = parseLengthText(text, "metric");
  const imperial = parseLengthText(text, "imperial");
  if (metric === null || imperial === null || Math.abs(metric - imperial) > 1e-9) return null;
  return metric;
}

const byMark = (a: JoinRow, b: JoinRow) => (a.mark < b.mark ? -1 : a.mark > b.mark ? 1 : 0);

export function printedColumnJoin(model: Pick<ModelState, "elements" | "settings">, input: PrintedColumnInput): PrintedColumnResult {
  const width = input.rule === RULE_IDS.exitClearWidth;
  if (width && input.supplied) return { refused: "The exit-width rule always uses the saved exit table." };
  if (!width && !input.supplied) {
    return { refused: `A printed column can be joined to ${Object.keys(PRINTED_COLUMN_RULES).join(", ")} so far, not "${input.rule}".` };
  }
  const rule = input.rule;
  const supplied = new Map<string, SuppliedVerdict>();
  if (input.supplied) {
    if (input.tolerance !== "exact" || !input.supplied.source.trim()) return { refused: "Supply a rule source and use exact text comparison." };
    for (const item of input.supplied.verdicts) {
      if (supplied.has(item.elementId)) return { refused: "Duplicate verdict for door " + item.elementId };
      supplied.set(item.elementId, item);
    }
  }
  const toleranceMm = width ? writtenLength(input.tolerance) : 0;
  if (toleranceMm === null || toleranceMm < 0) return { refused: `The tolerance "${input.tolerance}" isn't a length of 0 or more with its unit, such as "1 mm" or "1/8\\"".` };
  const units = unitSystemOf(model);
  const len = (mm: number) => lengthText(mm, units);
  const notes: string[] = [];

  // The model's doors by mark. A door with no mark can't be joined; two doors with one mark can't be told apart.
  const doors = new Map<string, BimElement[]>();
  let unmarked = 0;
  for (const el of Object.values(model.elements)) {
    const door = doorOf(el);
    if (!door) continue;
    const key = typeof door.mark === "string" ? markKey(door.mark) : "";
    if (key === "") unmarked++;
    else doors.set(key, [...(doors.get(key) ?? []), el]);
  }
  if (unmarked > 0) notes.push(`${unmarked} door${unmarked === 1 ? " has" : "s have"} no mark, so ${unmarked === 1 ? "it isn't" : "they aren't"} joined.`);

  const printed = new Map<string, PrintedRow[]>();
  for (const row of input.rows) {
    const key = markKey(row.mark);
    printed.set(key, [...(printed.get(key) ?? []), row]);
  }

  const calls = new Map<string, DisagreementCall>();
  for (const call of input.calls ?? []) {
    const key = markKey(call.mark);
    if (calls.has(key)) return { refused: `Two calls name mark ${key}; give one call per mark.` };
    calls.set(key, call);
  }

  const rows: JoinRow[] = [];
  const base = (mark: string, els: readonly BimElement[], p: string | null) => ({ mark, elementIds: els.map((e) => e.id).sort(), printed: p });
  const none = { printedLength: null, modelLength: null, modelVerdict: null, printedVerdict: null } as const;

  for (const [mark, prows] of printed) {
    const els = doors.get(mark) ?? [];
    if (prows.length > 1) {
      rows.push({ ...base(mark, els, prows.map((r) => r.value).join(" | ")), ...none, status: "ambiguous", why: `the printed column lists mark ${mark} ${prows.length} times` });
      continue;
    }
    const value = prows[0]!.value;
    if (els.length === 0) {
      rows.push({ ...base(mark, els, value), ...none, status: "unmodelled", why: `no door in the model has mark ${mark}` });
      continue;
    }
    if (els.length > 1) {
      rows.push({ ...base(mark, els, value), ...none, status: "ambiguous", why: `${els.length} doors in the model have mark ${mark}` });
      continue;
    }
    const el = els[0]!;
    if (input.supplied) {
      const result = supplied.get(el.id);
      if (!result || result.printedValue !== value || !value.trim() || !result.modelValue.trim()) {
        rows.push({ ...base(mark, els, value), ...none, status: "not_checked", why: "no supplied verdict for this door and printed value" });
        continue;
      }
      const { modelVerdict, printedVerdict, modelValue } = result;
      const facts = { ...base(mark, els, value), ...none, modelValue, modelVerdict, printedVerdict };
      if (modelVerdict === null || printedVerdict === null) {
        rows.push({ ...facts, status: "not_checked", why: "the supplied rule left a verdict undecided" });
        continue;
      }
      if (modelValue === value && modelVerdict === "passes" && printedVerdict === "passes") {
        rows.push({ ...facts, status: "agree", why: "both supplied verdicts pass on identical values" });
        continue;
      }
      const proposal: JoinedClass = modelValue !== value
        ? { by: "proposed", value: "model", why: "the supplied model value differs from the printed text" }
        : { by: "proposed", value: "design", why: "the values agree but a supplied verdict fails" };
      const call = calls.get(mark);
      const cls: JoinedClass = call ? { value: call.class, by: "person", why: call.why } : proposal;
      rows.push({ ...facts, status: "disagree", class: cls, why: proposal.why });
      continue;
    }
    const printedMm = writtenLength(value);
    if (printedMm === null || printedMm <= 0) {
      rows.push({ ...base(mark, els, value), ...none, status: "unreadable", why: `the printed value "${value}" isn't a length above 0 with its unit, such as "900 mm" or "3'-0\\""` });
      continue;
    }
    const printedLength = len(printedMm);
    const verdict = exitWidthVerdict(model.elements, el);
    if (verdict.s !== "checked") {
      const why = verdict.s === "not_exit" ? "the exit-width rule doesn't apply: it isn't an exit door" : `the exit-width rule doesn't check it: ${verdict.why}`;
      rows.push({ ...base(mark, els, value), ...none, printedLength, status: "not_checked", why });
      continue;
    }
    const modelVerdict = verdict.fails ? "fails" : "passes";
    const printedVerdict = verdict.passesAt(printedMm) ? "passes" : "fails";
    const same = Math.abs(verdict.widthMm - printedMm) <= toleranceMm + 1e-6;
    const facts = { printedLength, modelLength: len(verdict.widthMm), modelVerdict, printedVerdict } as const;
    const need = `the ${len(verdict.minWidthMm)} clear that ${verdict.occupants} occupants need (exit table "${verdict.table}"${verdict.deductionMm > 0 ? `, less ${len(verdict.deductionMm)}` : ""})`;
    if (same && modelVerdict === "passes" && printedVerdict === "passes") {
      rows.push({ ...base(mark, els, value), ...facts, status: "agree", why: `the model and the printed schedule both give ${len(verdict.widthMm)}, enough for ${need}` });
      continue;
    }
    let proposed: JoinedClass;
    if (!same) {
      const flips = modelVerdict !== printedVerdict ? `; the rule ${modelVerdict === "fails" ? "flags the model's width but not the printed one" : "passes the model's width but would flag the printed one"}` : "";
      proposed = { value: "model", by: "proposed", why: `the model's door is ${len(verdict.widthMm)} wide and the printed schedule says ${printedLength}${flips}` };
    } else {
      proposed = {
        value: "design",
        by: "proposed",
        why: `the scheduled width ${printedLength} ${printedVerdict === "fails" ? "is itself short of" : "is at the limit of"} ${need}; if that table row is wrong for this door, it is a rule error`,
      };
    }
    const call = calls.get(mark);
    const cls: JoinedClass = call ? { value: call.class, by: "person", why: call.why } : proposed;
    rows.push({ ...base(mark, els, value), ...facts, status: "disagree", class: cls, why: proposed.why });
  }

  for (const [mark, els] of doors) {
    if (printed.has(mark)) continue;
    rows.push({ ...base(mark, els, null), ...none, status: "unprinted", why: `the printed column doesn't list mark ${mark}` });
  }

  for (const [mark] of calls) {
    const row = rows.find((r) => r.mark === mark);
    if (!row || row.status !== "disagree") notes.push(`The call for mark ${mark} is ignored: it isn't a disagreement here${row ? ` (${row.status})` : ""}.`);
  }

  rows.sort(byMark);
  const counts = { agree: 0, disagree: 0, not_checked: 0, unreadable: 0, unprinted: 0, unmodelled: 0, ambiguous: 0 } satisfies Record<JoinStatus, number>;
  const classes = { model: 0, rule: 0, design: 0 } satisfies Record<DisagreementClass, number>;
  for (const row of rows) {
    counts[row.status]++;
    if (row.class) classes[row.class.value]++;
  }
  notes.push("A proposed class is the facts' reading, not a review: a model error says the model doesn't carry the printed value; a design question says the printed value itself fails the rule. A rule error is a person's call (calls).");
  if (input.supplied) notes.push("The named source supplied both verdicts and model text. The join compares formatted text exactly.");
  return { rule, ...(input.supplied ? { verdictSource: input.supplied.source } : {}),
    printedValue: width ? PRINTED_COLUMN_RULES[RULE_IDS.exitClearWidth] : input.column, source: input.source, column: input.column, tolerance: input.tolerance, counts, classes, rows, notes };
}
