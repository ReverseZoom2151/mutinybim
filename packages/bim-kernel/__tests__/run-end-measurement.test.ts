import { asElementId, asRevision, DEFAULT_SETTINGS, measureRunEnds, readSavedRunEndMeasurement, reopenSavedRunEndMeasurement, saveRunEndMeasurement, type Level, type ModelState, type RunSegment } from "../src";
import { to } from "@permitzip/bim-units";

const id = asElementId;
const meta = { version: 0, authoredRev: {} };
const level = (name: string, elevationMm: number): Level => ({ ...meta, kind: "level", id: id(name), name, elevationMm });
const one = level("lower", 0);
const two = level("upper", 3500);
const run = (name: string, floor: Level, x: number, z: number): RunSegment => ({
  ...meta, id: id(name), kind: "run_segment", domain: "duct", systemId: id("system"), levelId: floor.id,
  start: { x, y: 0, z }, end: { x, y: 1500, z },
  size: { shape: "round", diameter: 200 }, links: {}, branches: [], flow: 0,
});
const a = run("a", one, 0, 0);
const b = run("b", two, 3000, 500);
const startA = { elementId: a.id, end: "start" } as const;
const startB = { elementId: b.id, end: "start" } as const;
const model: ModelState["elements"] = { [one.id]: one, [two.id]: two, [a.id]: a, [b.id]: b };

it("combines measured plan distance with absolute elevation across storeys without edits", () => {
  const before = JSON.stringify(model);
  const result = measureRunEnds(model, startA, startB);
  if (result.kind !== "measured") throw new Error(result.reason);
  expect(to(result.distance, "mm")).toBe(5000);
  expect(to(result.inPlan, "mm")).toBe(3000);
  expect(to(result.elevationDifference, "mm")).toBe(4000);
  expect(JSON.stringify(model)).toBe(before);
});

it("distinguishes an ambiguous repeated anchor from two real, coincident ends", () => {
  expect(measureRunEnds(model, startA, startA)).toEqual({ kind: "unavailable", reason: "same_anchor" });
  const touching = { ...b, start: a.start, levelId: a.levelId };
  const result = measureRunEnds({ ...model, [b.id]: touching }, startA, startB);
  expect(result.kind === "measured" && to(result.distance, "mm")).toBe(0);
});

it("never backs into a number when a target or its level is gone", () => {
  expect(measureRunEnds({ [one.id]: one, [a.id]: a }, startA, startB)).toEqual({ kind: "unavailable", reason: "missing_run" });
  expect(measureRunEnds({ [one.id]: one, [a.id]: a, [b.id]: b }, startA, startB)).toEqual({ kind: "unavailable", reason: "missing_level" });
  expect(measureRunEnds(model, startA, { elementId: two.id, end: "start" })).toEqual({ kind: "unavailable", reason: "not_run" });
  const broken = { ...b, end: { x: 0, y: 0, z: NaN } };
  expect(measureRunEnds({ ...model, [b.id]: broken }, startA, { ...startB, end: "end" })).toEqual({ kind: "unavailable", reason: "missing_position" });
});


it("reopens a typed saved measurement and refuses changed models, revisions and rehosted geometry", () => {
  const snapshot: ModelState = { modelId: "measure-test", revision: asRevision(8), elements: model, connections: [], settings: DEFAULT_SETTINGS };
  const bCross = { ...b, end: { x: 4000, y: 0, z: 500 } };
  const exact = { ...snapshot, elements: { ...model, [b.id]: bCross } };
  const text = saveRunEndMeasurement(exact, startA, startB);
  if (!text) throw new Error("Missing eligible evidence");
  const parsed = readSavedRunEndMeasurement(text);
  if (!parsed) throw new Error("Cannot reopen saved measurement");
  expect(readSavedRunEndMeasurement(text.replace('"revision":8', '"revision":9'))).toBeNull();
  expect(readSavedRunEndMeasurement(text.replace('"format":', '"extra":true,"format":'))).toBeNull();
  expect(readSavedRunEndMeasurement(" ".repeat(4100) + text)).toBeNull();
  const result = reopenSavedRunEndMeasurement(exact, parsed);
  if (result.kind !== "reopened") throw new Error(result.reason);
  expect(to(result.measurement.distance, "mm")).toBe(5000);
  expect(result.measurement.angleIntoRuns && to(result.measurement.angleIntoRuns, "deg")).toBeCloseTo(90, 12);
  expect(reopenSavedRunEndMeasurement({ ...exact, modelId: "other-branch" }, parsed)).toEqual({ kind: "unavailable", reason: "wrong_model" });
  expect(reopenSavedRunEndMeasurement({ ...exact, revision: asRevision(9) }, parsed)).toEqual({ kind: "unavailable", reason: "stale_revision" });
  const newLevel = level("other-datum", two.elevationMm);
  const rehosted = { ...exact, elements: { ...exact.elements, [newLevel.id]: newLevel, [b.id]: { ...bCross, levelId: newLevel.id } } };
  expect(reopenSavedRunEndMeasurement(rehosted, parsed)).toEqual({ kind: "unavailable", reason: "anchor_changed" });
  expect(reopenSavedRunEndMeasurement({ ...exact, elements: { [one.id]: one, [a.id]: a } }, parsed))
    .toEqual({ kind: "unavailable", reason: "anchor_unavailable" });
  expect(saveRunEndMeasurement(exact, startA, startA)).toBeNull();
});

it("withholds a saved result when the run or its level has a deletion marker", () => {
  const snapshot: ModelState = { modelId: "measure-test", revision: asRevision(8), elements: model, connections: [], settings: DEFAULT_SETTINGS };
  const saved = readSavedRunEndMeasurement(saveRunEndMeasurement(snapshot, startA, startB) ?? "");
  if (!saved) throw new Error("Missing eligible evidence");
  const deletedRun = { ...a, deleted: true };
  const deletedLevel = { ...two, deleted: true };
  expect(reopenSavedRunEndMeasurement({ ...snapshot, elements: { ...model, [a.id]: deletedRun } }, saved))
    .toEqual({ kind: "unavailable", reason: "anchor_unavailable" });
  expect(reopenSavedRunEndMeasurement({ ...snapshot, elements: { ...model, [two.id]: deletedLevel } }, saved))
    .toEqual({ kind: "unavailable", reason: "anchor_unavailable" });
});

it("bounds imported receipt bytes, including multibyte model identifiers", () => {
  const snapshot: ModelState = { modelId: "界".repeat(100), revision: asRevision(8), elements: model, connections: [], settings: DEFAULT_SETTINGS };
  const receipt = saveRunEndMeasurement(snapshot, startA, startB);
  if (!receipt) throw new Error("Missing eligible evidence");
  expect(readSavedRunEndMeasurement(receipt)).not.toBeNull();
  const padded = receipt.padStart(4096);
  expect(new TextEncoder().encode(padded).byteLength).toBeGreaterThan(4096);
  expect(readSavedRunEndMeasurement(padded)).toBeNull();
});
