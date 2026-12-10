/** @jest-environment node */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { PACK_READ_POINT, isPackRefusal } from "@permitzip/bim-pack/runtime";
import { measureIn } from "@permitzip/bim-units";
import { GAP_RULE_IDS, PACK_VERSION, UNDERCUT_KEY, openings, openingsShowcaseCommands } from "../src";
import { apply, emptyModel, level, openingsSet, setValues, withElement } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("opening-undercut"), [level]);
const fixture = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
const doorId = "op-door-1";
const measured = apply(set, fixture, [setValues([doorId], { [UNDERCUT_KEY]: 8 })]);
const read = (model: typeof fixture, ...args: Parameters<typeof openings.undercut> extends [unknown, ...infer Rest] ? Rest : never) =>
  withPackSet(set, () => openings.undercut(model, ...args));
const findings = (model: typeof fixture) => runPackLint(model, set).filter((row) => row.rule === GAP_RULE_IDS.undercutNotChecked);

it("labels the unmeasured rated door not checked in the Showcase and when it is read in a blank workflow", () => {
  expect(fixture.elements["op-undercut-note"]).toMatchObject({ kind: "drawing_item", ownerId: "op-sheet" });
  expect(findings(fixture)).toEqual([expect.objectContaining({ elementIds: [doorId], message: expect.stringMatching(/bottom undercut not checked/) })]);
  expect(read(fixture, doorId, { value: 10, unit: "mm", source: "Synthetic approved criterion" })).toEqual({ status: "not_checked", reason: "measurement_missing" });
  expect(read(fixture, "op-door-2")).toEqual({ status: "not_checked", reason: "rating_unavailable" });
  const noWorkflow = apply(set, fixture, [setValues(["op-door-2"], { [UNDERCUT_KEY]: null })]);
  expect(findings(noWorkflow)).toEqual([]);
  expect(read(noWorkflow, doorId)).toEqual({ status: "not_checked", reason: "measurement_missing" });
  expect(read(fixture, "op-wall")).toBeNull();
});

it("does not mistake bad stored measurements or a bare default for complete evidence", () => {
  const door = fixture.elements[doorId]!;
  if (door.kind !== "opening") throw new Error("expected a door");
  const bad = withElement(fixture, { ...door, values: { ...door.values, [UNDERCUT_KEY]: -1 } });
  expect(read(bad, doorId)).toEqual({ status: "not_checked", reason: "measurement_unreadable" });
  expect(findings(bad)).toEqual([expect.objectContaining({ elementIds: [doorId] })]);
  expect(read(measured, doorId)).toMatchObject({ status: "not_checked", reason: "no_declared_maximum", measurement: { kind: "length" } });
  expect(findings(measured)).toEqual([]);
  expect(read(measured, doorId, { value: 8, unit: "kg", source: "Synthetic criterion" })).toMatchObject({ status: "not_checked", reason: "invalid_declared_maximum" });
  expect(read(measured, doorId, { value: 8, unit: "mm", source: " " })).toMatchObject({ status: "not_checked", reason: "invalid_declared_maximum" });
});

it("compares only a measured edge to a supplied typed maximum, keeping its source", () => {
  const check = (value: number, unit: string) => read(measured, doorId, { value, unit, source: "Door schedule review R1" });
  const result = check(0.5, "in");
  if (result?.status !== "within_declared_maximum") throw new Error("expected a declared comparison");
  expect(result.source).toBe("Door schedule review R1");
  expect(measureIn(result.measurement, "mm")).toBe(8);
  expect(measureIn(result.maximum, "mm")).toBeCloseTo(12.7);
  expect(check(8, "mm")?.status).toBe("within_declared_maximum");
  expect(check(7, "mm")?.status).toBe("exceeds_declared_maximum");
});

it("uses the bound add-on read, rejects incomplete input and keeps the model unchanged", () => {
  const reader = set.items(PACK_READ_POINT).find((row) => row.id === "openings.undercut");
  expect(reader).toBeDefined();
  const before = JSON.stringify(measured);
  const result = withPackSet(set, () => reader!.run(measured, { elementId: doorId, declared: { value: 7, unit: "mm", source: "Reviewed maximum" } }));
  expect(result).toMatchObject({ status: "exceeds_declared_maximum" });
  const bad = withPackSet(set, () => reader!.run(measured, { elementId: doorId, declared: { value: 8, unit: "mm" } }));
  expect(isPackRefusal(bad)).toBe(true);
  expect(JSON.stringify(measured)).toBe(before);
  expect(PACK_VERSION).toBe("0.9.0");
});
