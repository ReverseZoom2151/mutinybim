/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import example from "../examples/profile-route-alternatives";
import { building, checkScriptOutput, defineScript, resolveValues, routes, runScript, sliceModel, units, type ScriptDefinition } from "../src";
import type { RouteAlternativesResult } from "../src/route-alternatives";

const empty: ModelState = { modelId: "profile-route-alternatives", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const execute = (model: ModelState, definition: ScriptDefinition, values: Parameters<typeof resolveValues>[1] = {}) =>
  runScript(definition, { slice: sliceModel(model, definition.manifest.reads, [], SERVER_FEATURES), values: resolveValues(definition.manifest, values), scriptHash: "route-alternatives" });
async function seed(start = empty, definition = example): Promise<ModelState> {
  let saved: ModelState | undefined;
  const check = checkScriptOutput(start, await execute(start, definition), {
    features: SERVER_FEATURES, pictures: false, onAfterEdits(after) { saved = after; },
  });
  if (!check.ok || !saved) throw Error(JSON.stringify(check));
  return saved;
}
async function review(model: ModelState, missing = false, revision: number = model.revision) {
  const frozen = JSON.stringify(model);
  const output = await execute(model, example, { compare: true, model_id: model.modelId, revision, missing_obstacle: missing });
  expect(output).toMatchObject({ kind: "edits", batches: [], steps: 0 });
  expect(JSON.stringify(model)).toBe(frozen);
  return output.report?.[0]?.value as RouteAlternativesResult;
}

describe("feasibility-first native route comparison", () => {
  it("uses the same saved model and planner for each choice and refuses to rank the shorter blocked or unsupported route", async () => {
    const saved = await seed();
    const result = await review(saved);
    expect(result).toMatchObject({ state: "compared", nothingApplied: true, scope: "listed_obstacles_only", preferred: "detour", ranking: ["detour"] });
    if (result.state !== "compared") throw Error(result.reason);
    const [direct, detour, tooClose, diagonal] = result.choices;
    expect(direct).toMatchObject({ id: "direct", state: "blocked", actual: { continuity: "continuous_selection", fits: 0, centreline: { value: 10 } },
      clearance: { coverage: [{ id: "direct-s1", coverage: "native_polyhedra" }, { id: "alternatives-wall-1", coverage: "native_polyhedra" }],
        findings: [{ route: "direct-s1", other: "alternatives-wall-1", kind: "overlap" }] } });
    expect(detour).toMatchObject({ id: "detour", state: "feasible", actual: { fits: 2, centreline: { value: 14 }, continuity: "continuous_selection" },
      clearance: { findings: [] } });
    expect(direct?.previewFingerprint).not.toEqual(detour?.previewFingerprint);
    expect(tooClose).toMatchObject({ state: "blocked", clearance: { findings: [{ kind: "insufficient_gap", distance: { value: 0.1 } }] } });
    expect(diagonal).toMatchObject({ id: "diagonal", state: "refused" });
    expect(Object.values(saved.elements).filter((el) => el.kind === "run_segment")).toEqual([]);
  });

  it("keeps unavailable named geometry unknown, including when a native clear path exists on measured pairs", async () => {
    const result = await review(await seed(), true);
    expect(result).toMatchObject({ preferred: null, ranking: [],
      choices: [{ state: "blocked" }, { state: "unknown", clearance: { findings: [] } }, { state: "blocked" }, { state: "refused" }] });
    if (result.state !== "compared") throw Error(result.reason);
    expect(result.choices[1]?.clearance?.coverage).toContainEqual({ id: "alternatives-unavailable", version: null, kind: null, coverage: "missing" });
  });

  it("uses the registered open tray section and does not prefer one of two equal clear detours", async () => {
    const model = await seed();
    const check = defineScript({
      kind: "layout", reads: example.manifest.reads, parameters: {},
      run(ctx) {
        const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
        ctx.report("Review", routes.comparePreview(ctx, {
          base: { modelId: model.modelId, revision: model.revision }, level: ctx.model.levels()[0]!.id,
          system: { id: "open-tray", kind: "electrical.data_tray" },
          size: routes.openRect(units.mm(300), units.mm(100), units.mm(2)), elevation: units.mm(2800),
          start: point(0, 0), end: point(10000, 0),
          minimumClearance: units.mm(300), obstacles: ["alternatives-wall-1"],
          choices: [
            { id: "north", label: "North", via: [point(0, 2000), point(10000, 2000)] },
            { id: "south", label: "South", via: [point(0, -2000), point(10000, -2000)] },
          ],
        }));
      },
    });
    const output = await execute(model, check);
    expect(output.report?.[0]?.value).toMatchObject({ state: "compared", preferred: null, equallyRanked: ["north", "south"],
      choices: [{ state: "feasible", actual: { fits: 2 } }, { state: "feasible", actual: { fits: 2 } }] });
  });

  it("rejects stale inputs and requires the complete saved state", async () => {
    const model = await seed();
    expect(await review(model, false, model.revision + 1)).toMatchObject({ state: "not_checked", reason: expect.stringMatching(/changed/) });
    const withExtra = await seed(model, defineScript({
      kind: "layout", reads: { levels: true }, parameters: {},
      run(ctx) {
        ctx.edit({ type: "create_view", viewId: "extra-view", name: "Out of slice", viewType: "floor_plan",
          props: { level: "Level 1", discipline: "electrical", scale: 48 } });
      },
    }));
    expect(await review(withExtra)).toMatchObject({ state: "not_checked", reason: expect.stringMatching(/complete authorized saved model/) });
  });

  it("does not compare against an edited working copy or accidentally include proposed writes", async () => {
    const model = await seed();
    const edited = defineScript({
      kind: "layout", reads: example.manifest.reads, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Another floor", elevation: units.ft(20) });
        ctx.report("Review", routes.comparePreview(ctx, {
          base: { modelId: model.modelId, revision: model.revision }, level,
          system: { id: "test", kind: "electrical.busway_path" },
          size: routes.rect(units.in(8), units.in(5)), elevation: units.ft(8),
          start: { x: units.ft(0), y: units.ft(0) }, end: { x: units.ft(30), y: units.ft(0) },
          minimumClearance: units.ft(2), obstacles: ["alternatives-wall-1"],
          choices: [{ id: "a", label: "A", via: [] }, { id: "b", label: "B", via: [] }],
        }));
      },
    });
    const output = await execute(model, edited);
    expect(output.report?.[0]?.value).toMatchObject({ state: "not_checked" });
    expect(output).toMatchObject({ kind: "edits", steps: 1 });
  });
});
