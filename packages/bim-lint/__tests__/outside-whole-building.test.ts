/**
 * @jest-environment node
 *
 * Idea 61: "outside the building" judged against the whole building. The rule compared a part only with the floors
 * near its own height, so a sprinkler head high in a double-height room (no floor at its level there) read as outside
 * the building, and a native roof never entered the comparison at all. A part is now inside when any floor, roof,
 * space or room of the building is over or under it, on any level; the distance it reports is to the nearest of all of
 * them; and an exterior part (a fire department connection) can say so and is not checked.
 */
import { asElementId, type BimElement } from "@permitzip/bim-kernel";
import type { LinkedModelIndex } from "../src";
import { FT, Model, RTU, rulesFired } from "./fixtures";

const meta = { version: 1, authoredRev: {} };
const L2 = 14 * FT;
const ROOF = 30 * FT;

/** A synthetic station: a 60 x 40 ft Level 1 floor, a Level 2 floor over its west half only, and a roof over all of it. */
function station(opts: { roof?: "linked" | "none"; roofWidthFt?: number } = {}): LinkedModelIndex {
  const floor = (gid: string, name: string, top: number, x1: number) => ({
    globalId: gid,
    name,
    ifcClass: "IFCSLAB",
    kind: "slab" as const,
    storey: name,
    box: [0, 0, top - FT, x1, 40 * FT, top] as const,
    hull: [0, 0, x1, 0, x1, 40 * FT, 0, 40 * FT],
  });
  const roofW = (opts.roofWidthFt ?? 60) * FT;
  return {
    modelId: "linked-station-0",
    label: "Architecture",
    discipline: "architecture",
    storeys: [
      { name: "LEVEL 01", elevationMm: 0 },
      { name: "LEVEL 02", elevationMm: L2 },
      { name: "ROOF", elevationMm: ROOF },
    ],
    elements: [
      floor("st0-l1", "Level 1", 0, 60 * FT),
      floor("st0-l2", "Level 2", L2, 30 * FT),
      ...(opts.roof === "none" ? [] : [{ globalId: "st0-roof", name: "ROOF", ifcClass: "IFCROOF", kind: "roof" as const, storey: "ROOF", box: [0, 0, ROOF - FT, roofW, 40 * FT, ROOF] as const, hull: [0, 0, roofW, 0, roofW, 40 * FT, 0, 40 * FT] }]),
    ],
  };
}

function model(): Model {
  const m = new Model(false);
  m.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: L2 });
  m.ok({ type: "create_level", levelId: "lvl-roof", name: "ROOF", elevationMm: ROOF });
  return m;
}

/** A part at a plan point (feet) on a level, `aboveFt` over that level's floor. `location`: the type's stated location. */
function place(m: Model, partId: string, x: number, y: number, levelId: string, aboveFt: number, location?: string): void {
  if (!RTU) throw new Error("starter library is missing the RTU");
  const def = location === undefined ? RTU.definition : { ...RTU.definition, familyName: "Fire department connection, synthetic", typeParams: [...RTU.definition.typeParams, { name: "location", label: "Location", kind: "text" as const }], typeValues: { ...RTU.definition.typeValues, location } };
  const typeId = location === undefined ? RTU.id : `test:fdc-${location}@1`;
  const known = Object.values(m.head.elements).some((e) => e.id === typeId);
  m.ok({ type: "place_part", partId, typeId, ...(known ? {} : { partType: def }), levelId, position: { x: x * FT, y: y * FT }, offsetMm: aboveFt * FT, mark: partId.toUpperCase() });
}

const outside = (m: Model, linked: LinkedModelIndex[]) => rulesFired(m.head, linked).get("outside-building") ?? [];

describe("outside-building judged against the whole building (idea 61)", () => {
  it("a part high in the double-height bay, with no Level 2 floor under it, is inside the building", () => {
    const m = model();
    // East half: Level 2 has no floor here, the Level 1 floor is 24 ft below and the roof 4 ft above.
    place(m, "sh-1", 45, 20, "lvl-2", 10);
    expect(outside(m, [station()])).toEqual([]);
  });

  it("the same part with nothing of the building under or over it is still outside, and the distance is to the nearest surface on any level", () => {
    const m = model();
    // 6 ft past the roof's east edge (roof 0 to 64 ft); the Level 2 floor's edge is 40 ft away.
    place(m, "sh-2", 70, 20, "lvl-2", 10);
    const hits = outside(m, [station({ roofWidthFt: 64 })]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatch(/SH-2 is outside the building: 6'-0" past the edge of ROOF \(linked\)/);
  });

  it("a native roof counts as the building: a part under it, past every floor, is inside", () => {
    const m = model();
    const roof = { ...meta, id: asElementId("roof-1"), kind: "architecture.roof", levelId: "lvl-roof", outline: [{ x: 0, y: 0 }, { x: 64 * FT, y: 0 }, { x: 64 * FT, y: 40 * FT }, { x: 0, y: 40 * FT }], thicknessMm: 250, baseOffsetMm: 0 } as unknown as BimElement;
    m.put(roof);
    place(m, "sh-3", 62, 20, "lvl-2", 10);
    expect(outside(m, [station({ roof: "none" })])).toEqual([]);
  });

  it("an exterior part (a fire department connection) says so and is not checked; the same part unmarked is", () => {
    const m = model();
    place(m, "fdc-1", -2, 20, "lvl-1", 2, "exterior");
    expect(outside(m, [station()])).toEqual([]);
    const n = model();
    place(n, "fdc-2", -2, 20, "lvl-1", 2);
    expect(outside(n, [station()])[0]).toMatch(/FDC-2 is outside the building/);
  });
});
