/**
 * @jest-environment node
 *
 * #2118: walls, slabs, beams, columns and footings go out with their IFC 4.3 base quantity sets
 * (`Qto_WallBaseQuantities`, `Qto_SlabBaseQuantities`, `Qto_BeamBaseQuantities`, `Qto_ColumnBaseQuantities`,
 * `Qto_FootingBaseQuantities`), the values the kit's own takeoff (`measureElement`) gives for the same element, in the
 * file's units (lengths in mm, areas in m², volumes in m³). Nothing is guessed: a value the rule doesn't give is left
 * out. A set kept from an imported file is written as the file gave it.
 *
 * Fails before the fix: none of these elements had a base quantity set.
 */
import { measureElement, type ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { exportIfc, readStep, type ReadEntity, type StepFile } from "../src";
import { PROJECT, ofType, ref, refs, text } from "./a13a-ifc-support";

const ROOM = [
  { x: 0, y: 0 },
  { x: 6000, y: 0 },
  { x: 6000, y: 4000 },
  { x: 0, y: 4000 },
];

function building(): ModelState {
  const m = twoLevels("qto");
  m.ok({ type: "create_elements", idPrefix: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, points: ROOM, closed: true });
  m.ok({ type: "create_hosted", elementId: "d1", kind: "opening", openingType: "door", mark: "101", hostId: "w-1", s: 1500, side: 1, size: { widthMm: 900, heightMm: 2100 } });
  m.ok({ type: "create_element", elementId: "slab", kind: "slab", levelId: "L2", size: { thicknessMm: 200 }, placement: { kind: "area", outline: ROOM } });
  m.ok({ type: "create_element", elementId: "beam", kind: "beam", levelId: "L2", placement: { kind: "line", start: { x: 0, y: 2000 }, end: { x: 6000, y: 2000 } }, size: { widthMm: 200, depthMm: 400 } });
  m.ok({ type: "create_element", elementId: "col", kind: "column", levelId: "L1", placement: { kind: "point", position: { x: 3000, y: 2000 } }, size: { widthMm: 300, depthMm: 300, heightMm: 3000 } });
  m.ok({ type: "create_element", elementId: "ftg", kind: "component", category: "footing", classId: "struct.footing", levelId: "L1", placement: { kind: "point", position: { x: 3000, y: 2000 } }, size: { widthMm: 1200, depthMm: 1200 }, values: { mark: "F1", "struct.footing_thickness_mm": 450 } });
  return m.head;
}

/** The quantity sets the file gives an element, by set name then quantity name: the values as written. */
function quantitySets(file: StepFile, element: ReadEntity): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const rel of ofType(file, "IFCRELDEFINESBYPROPERTIES")) {
    if (!refs(rel, 4).includes(element.id)) continue;
    const set = file.entities.get(ref(rel, 5));
    if (set?.type !== "IFCELEMENTQUANTITY") continue;
    const values: Record<string, number> = {};
    for (const id of refs(set, 5)) {
      const q = file.entities.get(id);
      const v = q?.args[3];
      if (q && v?.kind === "number") values[text(q, 0) ?? ""] = v.value;
    }
    out[text(set, 2) ?? ""] = values;
  }
  return out;
}

function writtenAs(file: StepFile, type: string, name: (e: ReadEntity) => boolean = () => true): ReadEntity {
  const found = ofType(file, type).filter(name);
  if (found.length !== 1) throw new Error(`expected one ${type}, found ${found.length}`);
  return found[0]!;
}

describe("IFC export base quantities (#2118)", () => {
  const model = building();
  const { text: step, report } = exportIfc({ model, project: PROJECT, timeStamp: "2026-12-22T00:00:00" });
  const file = readStep(step);
  const measured = (id: string, key: string): number => {
    const el = model.elements[id];
    const v = el ? measureElement(model.elements, el)?.values[key] : undefined;
    if (v === undefined) throw new Error(`${id} has no ${key}`);
    return v;
  };

  it("a wall: Qto_WallBaseQuantities from its takeoff, less its door, with its thickness and height", () => {
    const wall = writtenAs(file, "IFCWALL", (e) => text(e, 0) === report.globalIds["w-1"]);
    const q = quantitySets(file, wall)["Qto_WallBaseQuantities"];
    expect(q).toBeDefined();
    expect(q?.["Length"]).toBeCloseTo(measured("w-1", "qto.length") * 1000, 6);
    expect(q?.["GrossSideArea"]).toBeCloseTo(measured("w-1", "qto.area_gross"), 9);
    expect(q?.["NetSideArea"]).toBeCloseTo(measured("w-1", "qto.area_net"), 9);
    expect(q?.["NetVolume"]).toBeCloseTo(measured("w-1", "qto.volume"), 9);
    expect(q?.["Width"]).toBeCloseTo(200, 6);
    expect(q?.["Height"]).toBeCloseTo(3000, 6);
    // The door comes off the net side, not the gross.
    expect(q?.["GrossSideArea"]).toBeCloseTo(6 * 3, 9);
    expect(q?.["NetSideArea"]).toBeCloseTo(6 * 3 - 0.9 * 2.1, 9);
  });

  it("every wall carries the set", () => {
    for (const wall of ofType(file, "IFCWALL")) expect(Object.keys(quantitySets(file, wall))).toContain("Qto_WallBaseQuantities");
  });

  it("a slab: Qto_SlabBaseQuantities NetArea, NetVolume and Depth", () => {
    const q = quantitySets(file, writtenAs(file, "IFCSLAB"))["Qto_SlabBaseQuantities"];
    expect(q?.["NetArea"]).toBeCloseTo(measured("slab", "qto.area"), 9);
    expect(q?.["NetVolume"]).toBeCloseTo(measured("slab", "qto.volume"), 9);
    expect(q?.["Depth"]).toBeCloseTo(200, 6);
    expect(q?.["NetArea"]).toBeCloseTo(24, 9);
  });

  it("a beam and a column: Length and NetVolume from their takeoff", () => {
    const beam = quantitySets(file, writtenAs(file, "IFCBEAM"))["Qto_BeamBaseQuantities"];
    expect(beam?.["Length"]).toBeCloseTo(measured("beam", "qto.length") * 1000, 6);
    expect(beam?.["NetVolume"]).toBeCloseTo(measured("beam", "qto.volume"), 9);
    expect(beam?.["NetVolume"]).toBeCloseTo(6 * 0.2 * 0.4, 9);
    const column = quantitySets(file, writtenAs(file, "IFCCOLUMN"))["Qto_ColumnBaseQuantities"];
    expect(column?.["Length"]).toBeCloseTo(measured("col", "qto.length") * 1000, 6);
    expect(column?.["NetVolume"]).toBeCloseTo(measured("col", "qto.volume"), 9);
  });

  it("a footing: NetVolume from its takeoff", () => {
    const q = quantitySets(file, writtenAs(file, "IFCFOOTING"))["Qto_FootingBaseQuantities"];
    expect(q?.["NetVolume"]).toBeCloseTo(measured("ftg", "qto.volume"), 9);
    expect(q?.["NetVolume"]).toBeCloseTo(1.2 * 1.2 * 0.45, 9);
  });

  it("nothing is guessed: a beam of no stated size has no volume", () => {
    const m = twoLevels("qto-unsized");
    m.ok({ type: "create_element", elementId: "beam", kind: "beam", levelId: "L2", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } } });
    const f = readStep(exportIfc({ model: m.head, project: PROJECT, timeStamp: "2026-12-22T00:00:00" }).text);
    const q = quantitySets(f, writtenAs(f, "IFCBEAM"))["Qto_BeamBaseQuantities"];
    expect(q?.["Length"]).toBeCloseTo(5000, 6);
    expect(q).not.toHaveProperty("NetVolume");
  });
});
