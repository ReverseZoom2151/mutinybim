/** @jest-environment node */
// Idea 277: a 650 and a 400 round branch leave opposite faces of a trunk 82 mm apart (a cross). Their collars don't
// meet, so the tap spacing rule spaces a tap only from taps on its own face; taps on one face keep the full spacing.
import { DEFAULT_SETTINGS, asRevision, executeCommand, validateModel, type Command, type ModelState, type Vec2 } from "../src";

const duct = { domain: "duct", size: { shape: "round", diameter: 750 }, system: { id: "supply", kind: "supply_air" } } as const;

function commit(model: ModelState, command: Command): ModelState {
  const result = executeCommand(model, command);
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}

function trunk(): ModelState {
  const empty: ModelState = { modelId: "opposite-taps", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = commit(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  return commit(level, { ...duct, type: "route_run", idPrefix: "trunk", levelId: "L1", elevationMm: 3000, points: [{ x: 0, y: 0 }, { x: 8000, y: 0 }] });
}

function branch(model: ModelState, idPrefix: string, x: number, toY: number, diameter: number) {
  const points: Vec2[] = [{ x, y: 0 }, { x, y: toY }];
  return executeCommand(model, { ...duct, size: { shape: "round", diameter }, type: "route_run", idPrefix, levelId: "L1", elevationMm: 3000, points, from: { kind: "run_branch", segmentId: "trunk-s1" } });
}

describe("taps on opposite faces at one station (idea 277)", () => {
  it("joins a branch leaving the opposite face 82 mm from another, as a cross", () => {
    const first = branch(trunk(), "a", 4000, 3000, 650);
    if (!first.ok) throw new Error(first.error.message);
    const second = branch(first.model, "b", 4082, -3000, 400);
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    expect(validateModel(second.model).filter((i) => i.code === "tap_spacing")).toEqual([]);
  });

  it("still refuses two branches 82 mm apart on the same face", () => {
    const first = branch(trunk(), "a", 4000, 3000, 650);
    if (!first.ok) throw new Error(first.error.message);
    expect(branch(first.model, "b", 4082, 3000, 400)).toMatchObject({ ok: false, error: { code: "tap_spacing" } });
  });

  it("spaces a tap from the nearest one on its own face even with an opposite tap between them", () => {
    const a = branch(trunk(), "a", 4000, 3000, 300);
    if (!a.ok) throw new Error(a.error.message);
    const b = branch(a.model, "b", 4100, -3000, 300);
    if (!b.ok) throw new Error(b.error.message);
    expect(branch(b.model, "c", 4300, 3000, 300)).toMatchObject({ ok: false, error: { code: "tap_spacing" } });
  });
});
