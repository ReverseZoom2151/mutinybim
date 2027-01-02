/** @jest-environment node */
import { asElementId, builtinPartType, partFloorContact } from "@permitzip/bim-kernel";
import { config, engineFor, FT, IN, linkedBuilding, Model } from "./fixtures";

const placement = ["floating-equipment", "buried-equipment"];
const sink = "builtin:plumbing-floor-sink@1";

function check(typeId: string, offsetMm: number, x = 10 * FT, onlyRules = placement) {
  const m = new Model();
  const type = builtinPartType(typeId);
  if (!type) throw new Error("Missing fixture " + typeId);
  m.ok({ type: "place_part", partId: "fixture", typeId, partType: type.definition, levelId: "lvl-1",
    position: { x, y: 10 * FT }, offsetMm, mark: "FIX-1" });
  return engineFor(m.head, [linkedBuilding()]).check({ config: config({ ruleset: "issue" }), onlyRules });
}

describe("a floor receptor with its grate at the floor", () => {
  it.each([
    [sink, -8 * IN],
    ["builtin:plumbing-floor-drain@1", -2 * IN],
    ["builtin:plumbing-floor-sink-zurn-z1900-nh@1", 0],
    ["builtin:plumbing-floor-drain-zurn-z415b-nh@2", 0],
  ] as const)("checks the grate of %s, whether its origin is the outlet or the grate", (typeId, offset) => {
    expect(check(typeId, offset)).toEqual([]);
  });

  it("reads a raised slab and still finds a receptor with nothing beneath its grate", () => {
    const m = new Model();
    const type = builtinPartType(sink);
    if (!type) throw new Error("Missing floor sink");
    const square = (x: number, side: number) => [
      { x, y: x }, { x: x + side, y: x }, { x: x + side, y: x + side }, { x, y: x + side },
    ];
    const outline = square(0, 12 * FT);
    m.put({
      id: asElementId("pad"), kind: "slab", version: 0, authoredRev: {}, outline, thickness: 6 * IN,
      partition: { level: "Level 1", zone: "Z1", discipline: "architecture" },
      placement: { kind: "area", levelId: asElementId("lvl-1"), outline, holes: [square(6 * FT, 4 * FT)], offsetMm: 6 * IN, vertical: "top" },
    });
    for (const [id, x] of [["flush", 3 * FT], ["opening", 8 * FT]] as const) {
      m.ok({ type: "place_part", partId: id, typeId: sink, ...(id === "flush" ? { partType: type.definition } : {}),
        levelId: "lvl-1", position: { x, y: x }, offsetMm: -2 * IN, mark: id });
    }
    expect(engineFor(m.head).check({ config: config({ ruleset: "issue" }), onlyRules: placement })).toEqual([
      expect.objectContaining({ rule: "floating-equipment", elementIds: ["opening"], message: expect.stringContaining("has no floor") }),
    ]);
  });

  it("keeps the actual body for the independent clash check", () => {
    expect(check(sink, -8 * IN, 10 * FT, ["clash-hard"]).map(f => f.rule)).toContain("clash-hard");
  });

  it("still reports a missing floor and measures a high or low grate from the floor", () => {
    expect(check(sink, -8 * IN, 70 * FT).map(f => f.rule)).toEqual(["floating-equipment"]);
    expect(check(sink, -6 * IN)).toEqual([expect.objectContaining({
      rule: "floating-equipment", message: expect.stringContaining(`floats 0'-2" above`),
    })]);
    expect(check(sink, -10 * IN, 10 * FT, ["buried-equipment"])).toEqual([expect.objectContaining({
      rule: "buried-equipment", message: expect.stringContaining(`sunk 0'-2" into`),
    })]);
  });
});

test("a floor contact follows the library entry and the physical mount, never a translated family label", () => {
  const source = builtinPartType(sink);
  if (!source) throw new Error("Missing floor sink");
  const renamed = { ...source.definition, familyName: "Sumidero" };
  expect(partFloorContact(sink, renamed)).toBe("top");
  expect(partFloorContact(sink, { ...renamed, source: { kind: "builtin", libraryVersion: "part-editor" } })).toBeUndefined();
  const m = new Model();
  m.ok({ type: "place_part", partId: "renamed", typeId: sink, partType: renamed, levelId: "lvl-1",
    position: { x: 10 * FT, y: 10 * FT }, offsetMm: -8 * IN, mark: "S-1" });
  expect(engineFor(m.head, [linkedBuilding()]).check({ config: config({ ruleset: "issue" }), onlyRules: placement })).toEqual([]);
  expect(partFloorContact(sink, renamed, "turned_over")).toBe("bottom");
  expect(partFloorContact(sink, renamed, "on_side")).toBeUndefined();
  expect(partFloorContact("custom", source.definition)).toBeUndefined();
  expect(partFloorContact(sink, { ...renamed, category: "mechanical_equipment" })).toBeUndefined();
  const field = { name: "floor_contact", label: "Floor contact", kind: "choice" as const, choices: ["top", "bottom"], default: "top" };
  const custom = { ...renamed, typeParams: [...renamed.typeParams, field] };
  expect(partFloorContact("custom", custom)).toBe("top");
  const placed = new Model();
  placed.ok({ type: "place_part", partId: "user-part", typeId: "custom", partType: custom, levelId: "lvl-1",
    position: { x: 10 * FT, y: 10 * FT }, offsetMm: -8 * IN, mark: "S-2" });
  expect(engineFor(placed.head, [linkedBuilding()]).check({ config: config({ ruleset: "issue" }), onlyRules: placement })).toEqual([]);
  expect(partFloorContact(sink, { ...custom, typeValues: { ...custom.typeValues, floor_contact: "bottom" } })).toBe("bottom");
});
