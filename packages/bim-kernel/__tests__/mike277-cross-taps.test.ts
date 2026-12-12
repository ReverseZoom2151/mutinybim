/**
 * @jest-environment node
 *
 * Idea #277: two branches that leave a level duct on opposite faces at one
 * station make a cross. Their takeoffs sit on opposite sides of the main and
 * can't collide, so the branch spacing check (600 mm by default) doesn't hold
 * them apart. Two branches on the same face still have to keep the spacing.
 */
import { DEFAULT_SETTINGS, asRevision, executeCommand, validateModel, type Command, type ModelState } from "../src";

const route = {
  type: "route_run",
  levelId: "L1",
  elevationMm: 3000,
  domain: "duct",
  size: { shape: "rect", width: 500, height: 300 },
  system: { id: "supply", kind: "supply_air" },
} as const;
const BRANCH = { shape: "round", diameter: 200 } as const;

function commit(model: ModelState, command: Command): ModelState {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function main(): ModelState {
  const empty: ModelState = { modelId: "mike277", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = commit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  return commit(level, { ...route, idPrefix: "main", points: [{ x: 0, y: 0 }, { x: 6000, y: 0 }] });
}

/** A branch leaving the main at `x`, heading to `y` (+ is left of travel, - is right). */
function branch(idPrefix: string, x: number, y: number): Command {
  return { ...route, size: BRANCH, idPrefix, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x, y: 0 }, { x, y }] };
}

function tapSides(model: ModelState): number[] {
  return Object.values(model.elements)
    .flatMap((e) => (e.kind === "run_fitting" && e.host?.segmentId === "main-s1" ? [e.host.side] : []))
    .sort();
}

describe("idea #277: taps on opposite faces at one station", () => {
  it("routes a branch on each side of the main at the same station, and the model validates", () => {
    const left = commit(main(), branch("left", 3000, 2000));
    const cross = executeCommand(left, branch("right", 3000, -2000));
    expect(cross.ok).toBe(true);
    if (!cross.ok) return;
    expect(tapSides(cross.model)).toEqual([-1, 1]);
    expect(validateModel(cross.model).filter((i) => i.code === "tap_spacing")).toEqual([]);
  });

  it("lets opposite branches sit closer than the spacing without being at one station", () => {
    const left = commit(main(), branch("left", 3000, 2000));
    expect(executeCommand(left, branch("right", 3250, -2000)).ok).toBe(true);
  });

  it("still keeps two branches on the same face apart", () => {
    const left = commit(main(), branch("left", 3000, 2000));
    expect(executeCommand(left, branch("left2", 3250, 2000))).toMatchObject({ ok: false, error: { code: "tap_spacing" } });
  });
});
