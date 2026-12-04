// SPDX-License-Identifier: Apache-2.0
import type { BimElement, ElementId } from "@permitzip/bim-kernel";
import { elementShape, measurePair } from "@permitzip/bim-lint";
import { z } from "zod";
import type { CheckItem } from "./check";
import { diffFingerprints, fingerprintModel, type ModelLike } from "./fingerprint";

const name = z.string().min(1).max(160);
const key = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/u);
const distance = z.number().finite().min(-100_000_000).max(100_000_000);
const units = z.enum(["mm", "cm", "m", "in", "ft"]);
const tolerance = distance.nonnegative().max(1000).default(0.1);
const selector = z.union([
  z.object({ kind: key, id: name }).strict(),
  z.object({ kind: key, label: name }).strict(),
]);
const field = z.array(key).min(1).max(6);
const endpoint = z.object({ element: selector, port: name }).strict();
const outcome = z.discriminatedUnion("type", [
  z.object({ type: z.literal("point"), element: selector, field, value: z.object({ x: distance, y: distance, z: distance.optional() }).strict(), unit: units, toleranceMm: tolerance }).strict(),
  z.object({ type: z.literal("length"), element: selector, field, value: distance, unit: units, toleranceMm: tolerance }).strict(),
  z.object({ type: z.literal("reciprocal_join"), a: endpoint, b: endpoint }).strict(),
  z.object({ type: z.literal("rect_run_clearance"), a: selector, b: selector, minimum: distance.positive(), unit: units }).strict(),
  z.object({ type: z.literal("untouched"), mayAdd: z.array(selector).max(64).default([]), mayChange: z.array(selector).max(64).default([]),
    mayRemove: z.array(selector).max(64).default([]), mayChangeConnections: z.boolean().default(false), mayChangeSettings: z.boolean().default(false) }).strict(),
]);
export type OutcomeExpectation = z.infer<typeof outcome>;
type Selector = z.infer<typeof selector>;
type Row = Record<string, unknown> & { id: string; kind: string };
type Result = Pick<CheckItem, "status" | "reason">;
const factor = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8 } as const;
const axes = ["x", "y", "z"] as const;

export function outcomeExpectations(input: unknown): OutcomeExpectation[] {
  return input === undefined ? [] : z.array(outcome).min(1).max(64).parse(input);
}

function object(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function savedRows(snapshot: ModelLike | null): Map<string, Row> | null {
  if (!snapshot) return null;
  const source = Array.isArray(snapshot.elements) ? snapshot.elements : Object.values(object(snapshot.elements) ?? {});
  if (!Array.isArray(snapshot.elements) && !object(snapshot.elements)) return null;
  const rows = new Map<string, Row>();
  for (const value of source) {
    const row = object(value);
    if (!row || typeof row.id !== "string" || typeof row.kind !== "string" || rows.has(row.id)) return null;
    rows.set(row.id, row as Row);
  }
  return rows;
}

function matches(row: Row, target: Selector): boolean {
  return row.kind === target.kind && ("id" in target ? row.id === target.id :
    [row.mark, row.name, row.number, row.label].some((value) => value === target.label));
}

function find(rows: Map<string, Row>, target: Selector): Row | null {
  const found = "id" in target ? [rows.get(target.id)].filter((value): value is Row => !!value) : [...rows.values()];
  const named = found.filter((row) => matches(row, target));
  return named.length === 1 ? named[0]! : null;
}

function own(parent: unknown, leaf: string): unknown {
  const record = object(parent);
  return record && Object.hasOwn(record, leaf) ? record[leaf] : undefined;
}

function followed(row: Row, fields: readonly string[]): unknown {
  return fields.reduce<unknown>(own, row);
}

function sameNumber(actual: unknown, expected: number, toleranceMm: number): boolean {
  return typeof actual === "number" && Number.isFinite(actual) && Math.abs(actual - expected) <= toleranceMm;
}

function link(row: Row, port: string): unknown {
  if (row.kind === "run_segment") return port === "start" || port === "end" ? own(row.links, port) : undefined;
  if (row.kind === "part") return row.planned === undefined ? own(row.links, port) : undefined;
  if (row.kind !== "run_fitting" || !Array.isArray(row.ports)) return undefined;
  const found = row.ports.filter((slot) => own(slot, "id") === port);
  return found.length === 1 ? own(found[0], "link") : undefined;
}

function fail(reason: string): Result { return { status: "fail", reason }; }
function pass(reason: string): Result { return { status: "pass", reason }; }
function unchecked(reason: string): Result { return { status: "unchecked", reason }; }

function safeRun(row: Row, rows: Map<string, Row>): boolean {
  const level = typeof row.levelId === "string" ? rows.get(row.levelId) : undefined;
  if (row.kind !== "run_segment" || !["duct", "wireway"].includes(String(row.domain)) ||
    own(row.size, "shape") !== "rect" || row.flex !== undefined || row.insulation !== undefined ||
    level?.kind !== "level" || typeof level.elevationMm !== "number" || !Number.isFinite(level.elevationMm) ||
    !axes.every((axis) => [own(row.start, axis), own(row.end, axis)].every((n) => typeof n === "number" && Number.isFinite(n)))) return false;
  const dim = [own(row.size, "width"), own(row.size, "height")];
  return dim.every((n) => typeof n === "number" && n > 0) && own(row.start, "z") === own(row.end, "z") &&
    (own(row.start, "x") !== own(row.end, "x")) !== (own(row.start, "y") !== own(row.end, "y"));
}

function check(
  expected: OutcomeExpectation, base: ModelLike | null, baseRows: Map<string, Row> | null,
  after: ModelLike | null, rows: Map<string, Row> | null,
): Result {
  if (!after || !rows) return unchecked("No valid saved end-state snapshot was captured.");
  if (expected.type === "untouched") {
    if (!base || !baseRows) return unchecked("No valid saved starting snapshot was captured.");
    const diff = diffFingerprints(fingerprintModel(base), fingerprintModel(after));
    const select = (selectors: readonly Selector[], candidateRows: Map<string, Row>) => {
      const selected = selectors.map((target) => find(candidateRows, target));
      return selected.every((row) => row !== null) ? new Set(selected.map((row) => row!.id)) : null;
    };
    const add = select(expected.mayAdd, rows), change = select(expected.mayChange, baseRows), remove = select(expected.mayRemove, baseRows);
    if (!add || !change || !remove) return fail("An allowed-change selector was absent or ambiguous in its required snapshot.");
    const unexpected = [...diff.added.filter((row) => !add.has(row.id)), ...diff.changed.filter((row) => !change.has(row.id)),
      ...diff.removed.filter((row) => !remove.has(row.id))];
    if (unexpected.length) return fail(`Unapproved record changes: ${unexpected.map((row) => row.id).slice(0, 8).join(", ")}.`);
    if (!expected.mayChangeConnections && diff.connections_changed) return fail("The model connection ledger changed outside the allowed scope.");
    if (!expected.mayChangeSettings && diff.settings_changed) return fail("The model settings changed outside the allowed scope.");
    return pass("All records, settings and connection changes are within the declared scope.");
  }
  if (expected.type === "reciprocal_join") {
    const a = find(rows, expected.a.element), b = find(rows, expected.b.element);
    if (!a || !b || a.id === b.id) return fail("Could not resolve two unique, distinct join endpoints.");
    const matchesPort = (ref: unknown, id: string, port: string) => own(ref, "elementId") === id && own(ref, "port") === port;
    return matchesPort(link(a, expected.a.port), b.id, expected.b.port) && matchesPort(link(b, expected.b.port), a.id, expected.a.port)
      ? pass("Each saved routing port refers back to the exact other port.") : fail("The saved routing ports do not reciprocate at the requested endpoints.");
  }
  if (expected.type === "rect_run_clearance") {
    const a = find(rows, expected.a), b = find(rows, expected.b);
    if (!a || !b || a.id === b.id) return fail("Could not resolve two unique, distinct clearance targets.");
    if (!safeRun(a, rows) || !safeRun(b, rows)) return unchecked("Exact coverage requires two placed, straight, bare, axis-aligned rectangular runs on known levels.");
    try {
      const elements = Object.fromEntries(rows) as unknown as Readonly<Record<ElementId, BimElement>>;
      const pieces = (row: Row) => elementShape(elements, elements[row.id as ElementId]!, () => null)?.pieces();
      const one = pieces(a), two = pieces(b);
      if (!one?.length || !two?.length) return unchecked("Native geometry produced no measured body for at least one target.");
      const limit = expected.minimum * factor[expected.unit];
      const measured = measurePair(one, two, 2 * limit + 1);
      if (measured.kind === "overlap") return fail(`The native solids overlap by ${measured.depthMm.toFixed(2)} mm.`);
      if (measured.gapMm < limit - 1e-6) return fail(`The native solids have ${measured.gapMm.toFixed(2)} mm gap, below ${limit} mm.`);
      return pass(Number.isFinite(measured.gapMm) ? `Measured ${measured.gapMm.toFixed(2)} mm gap against ${limit} mm.` : `The supported native solids are farther apart than ${limit} mm.`);
    } catch { return unchecked("Native geometry did not resolve for at least one target."); }
  }
  const selected = find(rows, expected.element);
  if (!selected) return fail("The named saved element was not uniquely present.");
  const actual = followed(selected, expected.field);
  const unitFactor = factor[expected.unit];
  if (expected.type === "length") return sameNumber(actual, expected.value * unitFactor, expected.toleranceMm)
    ? pass("The selected canonical millimetre field matches the declared length.") : fail("The selected field is missing or differs from the declared length.");
  const dimensions = axes.filter((axis) => expected.value[axis] !== undefined);
  return dimensions.every((axis) => sameNumber(own(actual, axis), expected.value[axis]! * unitFactor, expected.toleranceMm))
    ? pass("The selected point matches the declared coordinates in model millimetres.") : fail("At least one requested coordinate is missing or differs.");
}

/** Grade saved model state, never an agent's chosen command path or final wording. */
export function checkOutcomes(expectations: readonly OutcomeExpectation[], base: ModelLike | null, after: ModelLike | null): CheckItem[] {
  if (expectations.length === 0) return [];
  const before = savedRows(base), rows = savedRows(after);
  return expectations.map((expected, i) => ({
    id: `outcome[${i}]`, group: "positive", on: "saved_model", text: expected.type,
    ...check(expected, base, before, after, rows),
  }));
}
