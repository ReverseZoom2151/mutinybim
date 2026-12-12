/**
 * Clash tests that start from structure (idea #80): a beam through a wall.
 *
 * One 40 ft wall along x, 8 in thick and 14 ft high, on Level 1. Level 2 is at
 * 12 ft, so a 200 × 400 mm beam on Level 2 sits inside the wall's height.
 * Beams cross the wall north to south:
 *
 * - at 10 ft through plain wall: flagged;
 * - at 5 ft through a wall opening the beam fits: not flagged;
 * - at 25 ft through an opening too small for it: flagged;
 * - at 20 ft, ending at the wall's centre (a bearing seat): not a "through";
 * - at 30 ft on Level 1, below the wall's base: no overlap, not flagged.
 *
 * The rule is opt-in: the default and coordination checks don't run it, so
 * the Coordination panel's results don't change.
 */
import { OPENING_SILL_KEY, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { LintEngine, STRUCTURE_CLASH_RULE, activeLintRules } from "../src";
import { config, engineFor, FT, Model } from "./fixtures";

const L2 = 12 * FT;

function building(): ModelState {
  return withUpgradePolicy(() => true, () => {
    const m = new Model();
    m.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: L2 });
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", size: { thicknessMm: 203, heightMm: 14 * FT }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 40 * FT, y: 0 } } });
    // Beam z on Level 2: L2 - 400 .. L2. The fitting opening spans L2 - 600 .. L2 + 200; the small one is 150 mm square.
    m.ok({ type: "create_hosted", elementId: "op-fit", kind: "opening", openingType: "opening", mark: "OP-1", hostId: "w", s: 5 * FT, side: 1, size: { widthMm: 600, heightMm: 800 }, values: { [OPENING_SILL_KEY]: L2 - 600 } });
    m.ok({ type: "create_hosted", elementId: "op-small", kind: "opening", openingType: "opening", mark: "OP-2", hostId: "w", s: 25 * FT, side: 1, size: { widthMm: 150, heightMm: 150 }, values: { [OPENING_SILL_KEY]: L2 - 300 } });
    const beam = (id: string, x: number, y0: number, y1: number, levelId = "lvl-2") =>
      m.ok({ type: "create_element", elementId: id, kind: "beam", levelId, size: { widthMm: 200, depthMm: 400 }, placement: { kind: "line", start: { x: x * FT, y: y0 * FT }, end: { x: x * FT, y: y1 * FT } }, values: { mark: id.toUpperCase() } });
    beam("b-through", 10, -4, 4);
    beam("b-opening", 5, -4, 4);
    beam("b-small", 25, -4, 4);
    beam("b-bearing", 20, -4, 0);
    beam("b-below", 30, -4, 4, "lvl-1");
    return m.head;
  });
}

function structureFindings(model: ModelState) {
  const engine = new LintEngine([...activeLintRules(), STRUCTURE_CLASH_RULE]);
  engine.build(model);
  return engine.check({ config: config({ ruleset: "coordination" }) }).filter((f) => f.rule === "clash-structure");
}

describe("#80 structure-first clash: a beam through a wall", () => {
  const model = building();

  it("flags a beam through plain wall and through an opening too small for it, naming both", () => {
    const got = structureFindings(model);
    const beams = got.map((f) => f.elementIds.find((id) => id.startsWith("b-"))).sort();
    expect(beams).toEqual(["b-small", "b-through"]);
    for (const f of got) {
      expect(f.severity).toBe("error");
      expect(f.elementIds).toContain("w");
      expect(f.message).toMatch(/passes through .* with no opening/);
      expect(f.fix?.hint).toContain("building.wallOpening");
    }
  });

  it("leaves alone a beam through an opening it fits, a beam bearing in the wall and a beam below the wall", () => {
    const ids = structureFindings(model).flatMap((f) => f.elementIds);
    expect(ids).not.toContain("b-opening");
    expect(ids).not.toContain("b-bearing");
    expect(ids).not.toContain("b-below");
  });

  it("is opt-in: the default and coordination checks don't run it", () => {
    for (const ruleset of ["default", "coordination", "issue"] as const) {
      const all = engineFor(model).check({ config: config({ ruleset }) });
      expect(all.filter((f) => f.rule === "clash-structure")).toEqual([]);
    }
  });
});
