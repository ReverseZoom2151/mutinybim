/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, DEFAULT_SETTINGS, technicalRoomFitSchedule, type ModelState, type Opening, type PartInstance, type PartTypeElement, type Space, type TechnicalRoomRemovalPath, type Wall } from "../src";

/*
 * One held cabinet (2000 x 800, turned 90 degrees, so 800 wide in x at 1600..2400 and 2000 long in y at 1000..3000)
 * and a 900 door in the room's top wall (y = 4500, 200 thick) centred at x = 3600. The declared way out runs from the
 * cabinet to x = 3600, then up to the door's inside face at y = 4400, in a strip 800 wide (the cabinet's narrow side).
 * Hinged at the wall's end (x = 4050), the leaf sweeps a quarter circle of radius 900 into the side it swings to.
 */
const pt = (x: number, y: number) => ({ x, y });
const id = asElementId;
const meta = (key: string) => ({ id: id(key), version: 1, authoredRev: {} });
const typeOf = (key: string, size: [number, number]): PartTypeElement => ({ ...meta(key), kind: "part_type", definition: {
  familyName: "Cabinet", typeName: key, category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
  geometry: [{ kind: "box", center: [0, 0, 350], size: [size[0], size[1], 700] }], symbol: [{ kind: "rect", center: [0, 0], size }],
  clearances: [{ id: "service", name: "Sample service", purpose: "service_access", face: "front", depth: 500 }],
  connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "test" },
} });
const placed = (key: string, typeId: string, x: number, y: number, rotationDeg: number): PartInstance => ({ ...meta(key), kind: "part",
  typeId: id(typeId), levelId: id("L1"), position: pt(x, y), rotationDeg, offsetMm: 0, mark: key, values: {} });
const space = (key: string, outline: readonly { x: number; y: number }[]): Space => ({ ...meta(key), kind: "space", name: key, number: key,
  levelId: id("L1"), origin: { kind: "drawn" }, bounds: { kind: "outline", outline } });
const wall: Wall = { ...meta("top"), kind: "wall", start: pt(0, 4500), end: pt(4400, 4500), thickness: 200, height: 3000, wallType: "generic" } as Wall;
const door = (width: number): Opening => ({ ...meta("door"), kind: "opening", openingType: "door", mark: "D1", hostId: id("top"), offset: 3600, width, height: 2100, position: pt(3600, 4500) });

const base: ModelState = { modelId: "fit-model", revision: asRevision(10), settings: DEFAULT_SETTINGS, connections: [], elements: {
  L1: { ...meta("L1"), kind: "level", name: "Floor", elevationMm: 0 }, type: typeOf("type", [2000, 800]), small: typeOf("small", [300, 300]),
  part: placed("part", "type", 2000, 2000, 90), top: wall, door: door(900),
  drawing: { ...meta("drawing"), kind: "sheet", number: "Q-1", title: "Sample plan", viewIds: [] },
  roomy: space("roomy", [pt(0, 0), pt(4400, 0), pt(4400, 4500), pt(0, 4500)]),
  notched: space("notched", [pt(0, 0), pt(4400, 0), pt(4400, 4500), pt(2150, 4500), pt(2150, 2100), pt(1800, 2100), pt(1800, 4500), pt(0, 4500)]),
} };
const way: TechnicalRoomRemovalPath = { doorId: "door", pathMm: [pt(2000, 2000), pt(3600, 2000), pt(3600, 4400)], hinge: "end", swingsTo: "right" };
const spec = (removal: TechnicalRoomRemovalPath = way, notched: TechnicalRoomRemovalPath = { ...way, pathMm: [pt(2000, 2800), pt(3600, 2800), pt(3600, 4400)] }) => ({
  equipmentId: "part", drawingBasisIds: ["drawing"], inletIds: ["in"], clearanceIds: ["service"],
  variants: [{ name: "Wide", regionId: "roomy", removal }, { name: "Notched", regionId: "notched", removal: notched }] });
const removalOf = (model: ModelState, s = spec(), at = 0) => technicalRoomFitSchedule(model, s).variants[at]!.removal;

it("passes a declared way out through a wide enough door with the leaf swinging clear, under the same held basis", () => {
  expect(removalOf(base)).toMatchObject({ status: "clear", doorId: "door", movingWidthMm: 800, blockedBy: [],
    path: { inPlan: true, reachesDoor: true, endToDoorMm: 100 }, door: { clearWidthMm: 900, wideEnough: true }, swing: { hits: [] } });
  const plain = { ...spec(), variants: spec().variants.map(({ name, regionId }) => ({ name, regionId })) };
  expect(technicalRoomFitSchedule(base, spec()).basisId).toBe(technicalRoomFitSchedule(base, plain).basisId);
  expect(technicalRoomFitSchedule(base, plain).variants[0]!.removal).toBeNull();
  // The notched plan's path starts in the cut-out, so the same equipment has no way out in plan there.
  expect(removalOf(base, spec(), 1)).toMatchObject({ status: "blocked", path: { inPlan: false } });
});

it("names a part in the aisle, a door narrower than the equipment, and what the leaf sweeps into", () => {
  const aisle = { ...base, elements: { ...base.elements, box: placed("box", "small", 3600, 3200, 0) } };
  expect(removalOf(aisle)).toMatchObject({ status: "blocked", blockedBy: ["box"], swing: { hits: [] } });
  const narrow = { ...base, elements: { ...base.elements, door: door(700) } };
  expect(removalOf(narrow)).toMatchObject({ status: "blocked", door: { clearWidthMm: 700, wideEnough: false } });
  const beyond = { ...base, elements: { ...base.elements, beyond: placed("beyond", "small", 3600, 4900, 0) } };
  expect(removalOf(beyond)).toMatchObject({ status: "clear" });
  expect(removalOf(beyond, spec({ ...way, swingsTo: "left" }))).toMatchObject({ status: "blocked", blockedBy: [], swing: { swingsTo: "left", hits: ["beyond"] } });
});

it("leaves an unreadable door unmeasured and refuses an incomplete declaration", () => {
  const noDoor = { ...base, elements: { ...base.elements, door: { ...door(900), openingType: "window" as const } } };
  expect(removalOf(noDoor)).toMatchObject({ status: "unmeasurable", reasons: [expect.stringMatching(/live door/)] });
  expect(() => technicalRoomFitSchedule(base, spec({ ...way, pathMm: [pt(0, 0)] }))).toThrow(/2 to 16 plan points/);
  expect(() => technicalRoomFitSchedule(base, spec({ ...way, hinge: "middle" as "end" }))).toThrow(/hinge end/);
});
