import { elementsOfKind, type ModelState } from "@permitzip/bim-kernel";
import { ScriptRunError } from "./context";

/** Fixture units per fixture under one caller-supplied basis. */
export type FixtureUnitTable = Readonly<Record<string, number>>;

export interface FixtureUnitBasesSpec {
  /** All tables must use the same quantity throughout this comparison. */
  readonly unit: "DFU" | "WSFU";
  /** Each supplied basis by name. The first is the comparison baseline. */
  readonly bases: Readonly<Record<string, FixtureUnitTable>>;
  /** Fixture mark (default) or family name. Case and outer spaces are ignored. */
  readonly match?: "mark" | "family";
  /** Totals printed for these same fixtures, keyed by basis name. */
  readonly printed?: Readonly<Record<string, number>>;
}

export interface FixtureUnitMove {
  readonly fixture: string;
  readonly count: number;
  readonly from: number;
  readonly to: number;
  /** Count × (to − from), in the result's unit. */
  readonly change: number;
}

export interface FixtureUnitBasisTotal {
  readonly basis: string;
  /** A subtotal when incomplete. Missing values are never counted as zero. */
  readonly total: number;
  readonly complete: boolean;
  readonly unknown: readonly string[];
  readonly printed?: number;
  /** Total − printed, only when this basis covers the matched fixtures. */
  readonly gap?: number;
  /** Differences for fixtures with known values in both bases, by absolute impact. */
  readonly moves: readonly FixtureUnitMove[];
}

export interface FixtureUnitBasesResult {
  readonly unit: FixtureUnitBasesSpec["unit"];
  /** Only model parts whose key appears in at least one of the supplied tables. */
  readonly fixtures: readonly { readonly fixture: string; readonly count: number; readonly ids: readonly string[] }[];
  readonly totals: readonly FixtureUnitBasisTotal[];
  readonly summary: readonly string[];
}

const keyOf = (s: string) => s.trim().toLowerCase();
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const amountText = new Intl.NumberFormat("en", { maximumFractionDigits: 8, useGrouping: false });

function table(value: unknown, why: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new ScriptRunError(why);
  return value as Record<string, unknown>;
}

function validAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= Number.MAX_SAFE_INTEGER;
}

function totalsText(t: FixtureUnitBasisTotal, first: FixtureUnitBasisTotal, unit: FixtureUnitBasesSpec["unit"]): string {
  const part = !t.complete ? " (subtotal)" : "";
  const summary = [`${t.basis}: ${amountText.format(t.total)} ${unit}${part}`];
  if (t.unknown.length) summary.push(`not counting ${t.unknown.join(", ")}, which ${t.unknown.length === 1 ? "has" : "have"} no units in this basis`);
  if (t.basis !== first.basis) {
    if (t.complete && first.complete) {
      const d = t.total - first.total;
      summary.push(Math.abs(d) < 1e-8 ? `the same as ${first.basis}` : `${amountText.format(Math.abs(d))} ${d > 0 ? "more" : "fewer"} than ${first.basis}`);
      const top = t.moves[0];
      if (top) summary.push(`${top.fixture} moved it most (${top.count} × ${amountText.format(top.from)} → ${amountText.format(top.to)}, ${top.change > 0 ? "+" : "−"}${amountText.format(Math.abs(top.change))})`);
    } else {
      summary.push(`no total comparison with ${first.basis} on incomplete coverage`);
    }
  }
  if (t.printed !== undefined) {
    if (t.gap === undefined) summary.push(`the drawings print ${amountText.format(t.printed)}; no gap calculated without a complete basis`);
    else if (Math.abs(t.gap) < 1e-8) summary.push(`matches the printed ${amountText.format(t.printed)}`);
    else summary.push(`the drawings print ${amountText.format(t.printed)} (${amountText.format(Math.abs(t.gap))} ${t.gap > 0 ? "fewer" : "more"})`);
  }
  return summary.join("; ");
}

/** Compare caller-supplied load factors, never a built-in code table or an adopted model rule. */
export function auditFixtureUnitBases(model: ModelState, spec: FixtureUnitBasesSpec): FixtureUnitBasesResult {
  if (spec.unit !== "DFU" && spec.unit !== "WSFU") throw new ScriptRunError('Choose unit "DFU" or "WSFU" for all fixture-unit bases.');
  if (spec.match !== undefined && spec.match !== "mark" && spec.match !== "family") throw new ScriptRunError('Match fixture units by "mark" or "family".');
  const bases = Object.entries(table(spec.bases, "Give the basis names and a fixture-unit table for each."));
  if (bases.length === 0) throw new ScriptRunError("Give at least one fixture-unit basis.");
  const labels = new Map<string, string>();
  const values = new Map<string, Map<string, number>>();
  for (const [name, raw] of bases) {
    if (name.trim() === "") throw new ScriptRunError("Give every fixture-unit basis a name.");
    const entries = Object.entries(table(raw, `Basis "${name}" needs a table of fixture units, like { "WC-1": 6 }.`));
    const byKey = new Map<string, number>();
    for (const [fixture, fu] of entries) {
      const key = keyOf(fixture);
      if (!key) throw new ScriptRunError(`Basis "${name}" has a fixture with no name.`);
      if (byKey.has(key)) throw new ScriptRunError(`Basis "${name}" names fixture "${fixture.trim()}" twice after ignoring case and spaces.`);
      if (!validAmount(fu)) throw new ScriptRunError(`Basis "${name}" gives ${fixture} ${String(fu)} fixture units; give a finite number 0 or more.`);
      byKey.set(key, fu);
      if (!labels.has(key)) labels.set(key, fixture.trim());
    }
    values.set(name, byKey);
  }
  const printed = new Map<string, number>();
  for (const [name, amount] of Object.entries(spec.printed === undefined ? {} : table(spec.printed, "Provide printed totals by basis name."))) {
    if (!values.has(name)) throw new ScriptRunError(`A printed total is given for "${name}", which isn't one of the bases.`);
    if (!validAmount(amount)) throw new ScriptRunError(`The printed total for "${name}" must be a finite number 0 or more.`);
    printed.set(name, amount);
  }
  const partsByKey = new Map<string, string[]>();
  for (const part of elementsOfKind(model.elements, "part")) {
    if (part.planned) continue;
    const type = model.elements[part.typeId];
    if (spec.match === "family" && type?.kind !== "part_type") throw new ScriptRunError(`Can't match parts by family because part ${part.id} has no readable type ${part.typeId}.`);
    const key = keyOf(spec.match === "family" && type?.kind === "part_type" ? type.definition.familyName : part.mark);
    if (!labels.has(key)) continue;
    const ids = partsByKey.get(key) ?? [];
    ids.push(part.id);
    partsByKey.set(key, ids);
  }
  const matched = [...partsByKey].sort(([a], [b]) => byText(labels.get(a)!, labels.get(b)!));
  const fixtures = matched.map(([key, ids]) => ({ fixture: labels.get(key)!, count: ids.length, ids: ids.sort() }));
  const firstBasis = bases[0]![0];
  const baseline = values.get(firstBasis)!;
  const totals: FixtureUnitBasisTotal[] = [...values].map(([basis, byKey]) => {
    let total = 0;
    const unknown: string[] = [];
    const moves: FixtureUnitMove[] = [];
    for (const [key, ids] of matched) {
      const count = ids.length;
      const fixture = labels.get(key)!;
      const fu = byKey.get(key);
      if (fu === undefined) {
        unknown.push(fixture);
        continue;
      }
      total += count * fu;
      if (!validAmount(total)) throw new ScriptRunError(`Basis "${basis}" has a subtotal too large to report accurately.`);
      const was = baseline.get(key);
      if (basis !== firstBasis && was !== undefined && was !== fu) moves.push({ fixture, count, from: was, to: fu, change: count * (fu - was) });
    }
    moves.sort((a, b) => Math.abs(b.change) - Math.abs(a.change) || byText(a.fixture, b.fixture));
    const complete = matched.length > 0 && unknown.length === 0;
    const published = printed.get(basis);
    return { basis, total, complete, unknown, ...(published === undefined ? {} : { printed: published }), ...(published !== undefined && complete ? { gap: total - published } : {}), moves };
  });
  const first = totals[0]!;
  const summary = totals.map((t) => totalsText(t, first, spec.unit));
  if (fixtures.length === 0) summary.push(`No placed parts matched the supplied fixture ${spec.match === "family" ? "families" : "marks"}; there is no fixture takeoff to compare.`);
  return { unit: spec.unit, fixtures, totals, summary };
}
