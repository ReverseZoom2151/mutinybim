/** @jest-environment node */
import { checkOutcomes, outcomeExpectations } from "../outcomes";

const wall = { kind: "wall", id: "partition", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 }, size: { thickness: 150 } };
const other = { kind: "wall", id: "outside", start: { x: 0, y: 9000 }, end: { x: 3000, y: 9000 } };
const level = { kind: "level", id: "floor", elevationMm: 0 };
const duct = (id: string, y: number) => ({
  id, kind: "run_segment", domain: "duct", levelId: level.id, start: { x: 0, y, z: 3000 }, end: { x: 5000, y, z: 3000 },
  size: { shape: "rect", width: 200, height: 150 },
});
const source = { ...duct("supply", 0), links: { end: { elementId: "bend", port: "a" } } };
const bend = { id: "bend", kind: "run_fitting", ports: [{ id: "a", link: { elementId: source.id, port: "end" } }] };
const returnDuct = duct("return", 500);
const target = (kind: string, id: string) => ({ kind, id });
const rows = [wall, other, level, source, bend, returnDuct];
const base = { elements: rows, settings: { name: "test" }, connections: [] };
const after = { ...base, elements: [{ ...wall, start: { x: 0, y: 304.8 }, end: { x: 3000, y: 304.8 } }, ...rows.slice(1)] };
const expectations = outcomeExpectations([
  { type: "point", element: target("wall", wall.id), field: ["end"], value: { x: 3, y: 0.3048 }, unit: "m" },
  { type: "length", element: target("wall", wall.id), field: ["size", "thickness"], value: 15, unit: "cm" },
  { type: "reciprocal_join", a: { element: target(source.kind, source.id), port: "end" }, b: { element: target(bend.kind, bend.id), port: "a" } },
  { type: "rect_run_clearance", a: target(source.kind, source.id), b: target(returnDuct.kind, returnDuct.id), minimum: 11, unit: "in" },
  { type: "untouched", mayChange: [target(wall.kind, wall.id)] },
]);

test("reads exact saved positions, units, reciprocal ends, and native clearance without needing a trace", () => {
  const checks = checkOutcomes(expectations, base, after);
  expect(checks.map((row) => row.status)).toEqual(Array(5).fill("pass"));
  expect(checks[3]?.reason).toContain("300.00 mm");
});

test("rejects wrong units, wrong target, one-sided ports, contact, and unrelated changes", () => {
  const different = { ...after, elements: [{ ...wall, end: { x: 3000, y: 12 } }, { ...other, end: { x: 3000, y: 9304.8 } },
    level, source, { ...bend, ports: [{ id: "a", link: { elementId: source.id, port: "start" } }] }, duct("return", 200)] };
  expect(checkOutcomes(expectations, base, different).map((row) => row.status)).toEqual(["fail", "pass", "fail", "fail", "fail"]);
  expect(checkOutcomes(expectations, base, { ...after, settings: {} })[4]?.reason).toContain("settings changed");
  expect(checkOutcomes(expectations, base, { ...after, connections: ["other"] })[4]?.reason).toContain("ledger changed");
});

test("does not mistake missing body, missing snapshot or ambiguous target for measured clearance", () => {
  const missingLevel = { ...after, elements: after.elements.filter((row) => row.id !== level.id) };
  expect(checkOutcomes([expectations[3]!], base, missingLevel)[0]?.status).toBe("unchecked");
  const unresolved = { ...after, elements: after.elements.map((row) => row.id === returnDuct.id ? { ...returnDuct, flex: {} } : row) };
  expect(checkOutcomes([expectations[3]!], base, unresolved)[0]?.status).toBe("unchecked");
  expect(checkOutcomes(expectations, base, null).every((row) => row.status === "unchecked")).toBe(true);
  expect(checkOutcomes(expectations, base, { elements: [...rows, ...rows] }).every((row) => row.status === "unchecked")).toBe(true);
  expect(() => outcomeExpectations([{ ...expectations[1], unit: "lb" }])).toThrow();
});
