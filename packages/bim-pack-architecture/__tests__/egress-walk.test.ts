// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type Level, type ModelState, type PartInstance, type PartTypeElement,
} from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";
import { evaluateEgressWalk } from "../src";

const record = (id: string) => ({ id: asElementId(id), version: 1, authoredRev: {} });
const level: Level = { ...record("L1"), kind: "level", name: "First", elevationMm: 3200,
  partition: { level: "*", zone: "*", discipline: "architecture" } };
function model(...records: BimElement[]): ModelState {
  return { modelId: "walk", elements: Object.fromEntries([level, ...records].map(r => [r.id, r])),
    connections: [], settings: DEFAULT_SETTINGS, revision: asRevision(1) };
}
const mm = (value: number) => measure("length", value, "mm");
const path = [-2000, 0, 2000].map(x => ({ x: mm(x), y: mm(0) }));
const route = { path, level: level.id, corridorWidth: mm(1800) };

it("clips a rotated chair against only the intersecting leg", () => {
  const chair = { ...record("seat"), kind: "component", category: "furniture", typeName: "Chair", rotationDeg: 90,
    position: { x: 700, y: 600 }, size: { x: 400, y: 200 }, partition: { level: level.name, zone: "Z1", discipline: "architecture" } } as const;
  const r = evaluateEgressWalk(model(chair), route);
  expect(r.distance.value).toBe(4);
  expect(r.legs[0]?.clearWidth.value).toBeCloseTo(1.8);
  expect(r.legs[1]?.limitingIds).toEqual(["seat"]);
  expect(r.clearWidth?.value).toBeCloseTo(1.3);
  expect(evaluateEgressWalk(model(chair), { ...route, path: [...path].reverse() }).clearWidth).toEqual(r.clearWidth);
});

it("keeps overhead equipment clear and blocks a thin low part between stations", () => {
  const type: PartTypeElement = { ...record("type"), kind: "part_type", definition: {
    familyName: "Equipment", typeName: "Unit", category: "mechanical_equipment", typeParams: [], typeValues: {},
    instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 450], size: [10, 600, 900] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [10, 600] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test@1" },
  } };
  const part: PartInstance = { ...record("unit"), kind: "part", typeId: type.id, levelId: level.id, position: { x: 123, y: 0 },
    offsetMm: 1750, rotationDeg: 0, mark: "P", values: {} };
  expect(evaluateEgressWalk(model(type, part), route).status).toBe("measured");
  expect(evaluateEgressWalk(model(type, { ...part, offsetMm: 500 }), route)).toMatchObject({ status: "blocked", clearWidth: mm(0) });
  expect(evaluateEgressWalk(model(part), route)).toMatchObject({ status: "unknown", unresolvedIds: ["unit"], clearWidth: null });
});

it("blocks a stair footprint and withholds a width when its upper storey is missing", () => {
  const stair = { ...record("stair"), kind: "architecture.stair", levelId: level.id, topLevelId: "L2",
    start: { x: 1000, y: -300 }, end: { x: 1000, y: 4800 }, widthMm: 950 } as unknown as BimElement;
  const upper = { ...level, ...record("L2"), name: "Second", elevationMm: 6200 };
  expect(evaluateEgressWalk(model(stair, upper), route).status).toBe("blocked");
  expect(evaluateEgressWalk(model(stair), route)).toMatchObject({ status: "unknown", unresolvedIds: ["stair"], clearWidth: null });
});

it("rejects degenerate paths and widths", () => {
  expect(() => evaluateEgressWalk(model(), { ...route, path: [path[0]!, path[0]!] })).toThrow(/distinct/);
  expect(() => evaluateEgressWalk(model(), { ...route, corridorWidth: mm(0) })).toThrow(/positive/);
});
