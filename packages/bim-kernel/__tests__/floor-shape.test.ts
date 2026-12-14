import { measure } from "@permitzip/bim-units";
import { captureFloorShape, cleanFloorShape } from "../src/placement/floor-shape";
import type { BimElement } from "../src/types";

const level = { id: "original-level", name: "Old datum", kind: "level", elevationMm: 2800 } as BimElement;
const outline = [{ x: 0, y: 0 }, { x: 8000, y: 0 }, { x: 8000, y: 5000 }, { x: 0, y: 5000 }];
const slab = { id: "original-slab", kind: "slab", outline, partition: { level: "Old datum" }, thickness: 200,
  typeId: "old-type", values: { room: "old-room", approval: "signed" },
  placement: { kind: "area", outline, levelId: level.id, offsetMm: 25, vertical: "bottom" } } as unknown as BimElement;

test("capture transports only the top face, unit and datum", () => {
  const shape = captureFloorShape(slab, [level], "ft");
  expect(shape).toMatchObject({ unit: "ft", elevation: measure("length", 2800, "mm"), offset: measure("length", 225, "mm") });
  expect(JSON.stringify(shape)).not.toMatch(/old-|original-|signed|approval/);
  const extended = { ...shape, roomId: "old-room", approval: true, outline: shape.outline.map(p => ({ ...p, host: slab.id })) };
  expect(cleanFloorShape(extended)).toEqual(shape);
  expect(outline[1]!.x).toBe(8000);
});
test("no missing, moved or ambiguous source datum", () => {
  expect(() => captureFloorShape(slab, [], "mm")).toThrow(/level/);
  expect(() => captureFloorShape(slab, [level, { ...level, id: "other" as BimElement["id"] }], "mm")).toThrow(/level/);
  expect(() => captureFloorShape(level, [level], "mm")).toThrow(/slab/);
});
test("reject unreadable shapes before creating the target level", () => {
  const s = captureFloorShape(slab, [level], "mm");
  expect(() => cleanFloorShape({ ...s, holes: [s.outline] })).toThrow();
  expect(() => cleanFloorShape({ ...s, outline: s.outline.slice(0, 2) })).toThrow();
  expect(() => cleanFloorShape({ ...s, elevation: measure("area", 4, "m2") })).toThrow(/length/);
  expect(() => cleanFloorShape({ ...s, outline: [...s.outline].reverse().map((_p, i, a) => a[[0, 2, 1, 3][i]!]!) })).toThrow();
});
