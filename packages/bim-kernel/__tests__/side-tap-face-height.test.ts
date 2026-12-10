/**
 * @jest-environment node
 *
 * Idea #247 from Mike's idea bank: a takeoff sized against the face it leaves
 * from. Two heat pumps feed slot diffusers from flat ducts, 150 mm wide in
 * plan and 450 mm tall, with 200 mm round takeoffs off the tall side. Every
 * one was refused ("tapped at 5"Ø and needs a transition; leg 1 is too short
 * for it"): the side tap was capped by the duct's plan width. A side tap is
 * cut into the side wall, so the wall's height limits it, not how deep the
 * duct runs behind it.
 */
import { DEFAULT_SETTINGS, branchFitMessage, branchFitsTrunk, executeCommand, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSize } from "../src";

const SUPPLY = { id: "sa-1", kind: "supply_air" as const, name: "Supply Air" };
const FLAT: RunSize = { shape: "rect", width: 150, height: 450 };
const R200: RunSize = { shape: "round", diameter: 200 };

function run(m: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let cur = m;
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`${cmd.type} refused: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
    return cur;
  });
}

function flatTrunk(): ModelState {
  const base: ModelState = { modelId: "side-tap-face", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(base, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "route_run", idPrefix: "flat", levelId: "L1", domain: "duct", size: FLAT, elevationMm: 3000, system: SUPPLY, points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }] },
  ]);
}

describe("a side tap on a flat duct is sized against the side it is cut into", () => {
  it("a 200 mm round fits the 450 mm tall side of a 150 mm wide duct", () => {
    expect(branchFitsTrunk(R200, FLAT, undefined, false).ok).toBe(true);
    expect(branchFitMessage(R200, FLAT, undefined, false)).toBeNull();
    // Taller than the side: still refused, in words naming the side.
    expect(branchFitMessage({ shape: "round", diameter: 500 }, FLAT, undefined, false)).toBe(`a 19⅝"Ø branch is taller than the side of its 5⅞"x17¾" trunk`);
  });

  it("routes the 200 mm takeoff off the side at full size, with no transition, on a short leg", () => {
    const m = run(flatTrunk(), [
      { type: "route_run", idPrefix: "tap", levelId: "L1", domain: "duct", size: R200, elevationMm: 3000, system: SUPPLY, from: { kind: "run_branch", segmentId: "flat-s1" }, points: [{ x: 3000, y: 0 }, { x: 3000, y: 600 }] },
    ]);
    const fittings = Object.values(m.elements).filter((e): e is RunFitting => e.kind === "run_fitting" && e.id.startsWith("tap"));
    const tap = fittings.find((f) => f.host?.segmentId === "flat-s1");
    expect(tap).toBeDefined();
    expect(tap!.ports.every((p) => p.size.shape === "round" && p.size.diameter === 200)).toBe(true);
    expect(fittings.filter((f) => f.fittingType === "transition")).toHaveLength(0);
    expect(validateModel(m)).toEqual([]);
  });
});
