/** @jest-environment node */
import { DEFAULT_SETTINGS, applyChangeset, planCommit, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, routes, runScript, sliceModel, units, type VerticalPipeRiserSpec } from "../src";

installFirstPartyAddOns();
const features = new Set<string>(SERVER_FEATURES);
const empty: ModelState = { modelId: "three-story-fixture", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const geometryKinds = ["mep_system", "run_segment", "run_fitting"];
const size = { shape: "pipe", nominalMm: 25.4, material: "black_steel" } as const;

function save(model: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy((feature) => features.has(feature), () => planCommit(model, [], {
    idempotencyKey: `fixture-${model.revision}`, baseRevision: model.revision,
    actor: { id: "route-reviewer", name: "Synthetic route reviewer", kind: "human" }, command,
  }, () => "2026-12-06T00:00:00.000Z", []));
  if (!d.ok) throw new Error(d.error.message);
  return applyChangeset(model, d.changeset);
}

let model: ModelState;
let spec: VerticalPipeRiserSpec;
beforeAll(() => {
  model = [
    { type: "create_level", levelId: "lower", name: "Lower", elevationMm: 1000 },
    { type: "create_level", levelId: "middle", name: "Middle", elevationMm: 4200 },
    { type: "create_level", levelId: "upper", name: "Upper", elevationMm: 7550 },
    { type: "create_level", levelId: "above", name: "Above", elevationMm: 11000 },
    { type: "create_level", levelId: "datum", name: "Plenum", elevationMm: 2000 },
    { type: "route_run", idPrefix: "seed", levelId: "lower", domain: "pipe", size,
      system: { id: "existing", kind: "natural_gas" }, elevationMm: 400,
      points: [{ x: 0, y: 0 }, { x: 2500, y: 0 }] },
  ].reduce((head, command) => save(head, command as Command), empty);
  model = JSON.parse(JSON.stringify(model)) as ModelState;
  spec = { modelId: model.modelId, revision: model.revision, systemId: "existing", lowerLevelId: "lower", upperLevelId: "upper",
    at: { x: units.mm(1500), y: units.mm(1800) }, lowerHeight: units.mm(250), upperHeight: units.mm(300), size,
    riserId: "checked", branchLevels: ["middle", "above", "removed", "middle"] };
});

async function preview(changes: Partial<VerticalPipeRiserSpec> = {}, readsKinds = geometryKinds, pending = false) {
  const script = defineScript({
    kind: "route", reads: { levels: true, kinds: readsKinds }, parameters: {},
    run(ctx) {
      if (pending) building.level(ctx, { id: "unapproved", name: "Unapproved", elevation: units.ft(50) });
      ctx.report("Native riser evidence", routes.reviewVerticalPipeRiser(ctx, { ...spec, ...changes }));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), scriptHash: "riser-review", values: {} });
  if (result.kind !== "edits") throw new Error(JSON.stringify(result));
  return result;
}

it("reviews three exact storeys and reciprocal native split ports with no guessed branches", async () => {
  const result = await preview();
  expect(result.batches).toEqual([]);
  expect(result.report?.[0]?.value).toMatchObject({
    status: "checked", staged: false, systemId: "existing", modelId: model.modelId, revision: model.revision,
    checkedStories: ["lower", "middle", "upper"], splitDatums: ["datum", "middle", "upper"],
    runs: [
      { id: "checked-s1", frameLevelId: "lower", storyLevelId: "lower", startMm: { x: 1500, y: 1800, z: 1250 }, endMm: { z: 2000 },
        ports: [{ port: "start", linkedTo: null }, { port: "end", linkedTo: { elementId: "checked-s2", port: "start" } }] },
      { id: "checked-s2", frameLevelId: "lower", storyLevelId: "lower", startMm: { z: 2000 }, endMm: { z: 4200 },
        ports: [{ port: "start", linkedTo: { elementId: "checked-s1", port: "end" } }, { port: "end", linkedTo: { elementId: "checked-s3", port: "start" } }] },
      { id: "checked-s3", frameLevelId: "lower", storyLevelId: "middle", startMm: { z: 4200 }, endMm: { z: 7550 },
        ports: [{ port: "start", linkedTo: { elementId: "checked-s2", port: "end" } }, { port: "end", linkedTo: { elementId: "checked-s4", port: "start" } }] },
      { id: "checked-s4", frameLevelId: "lower", storyLevelId: "upper", startMm: { z: 7550 }, endMm: { z: 7850 },
        ports: [{ port: "start", linkedTo: { elementId: "checked-s3", port: "end" } }, { port: "end", linkedTo: null }] },
    ],
    fittings: [],
    requestedBranches: [
      { levelId: "middle", status: "unresolved_requires_explicit_branch" },
      { levelId: "above", status: "outside_route" },
      { levelId: "removed", status: "story_unread_or_missing" },
    ],
  });
  expect(model.elements["checked-s1"]).toBeUndefined();
});

it("stages one normal native operation and only the approved new route survives saved replay", async () => {
  const result = await preview({ stage: true });
  expect(result.report?.[0]?.value).toMatchObject({ status: "checked", staged: true });
  expect(result.steps).toBe(1);
  expect(result.batches).toHaveLength(1);
  expect(checkScriptOutput(model, result, { features: SERVER_FEATURES, pictures: false }).ok).toBe(true);
  const reopened = JSON.parse(JSON.stringify(save(model, result.batches[0]!))) as ModelState;
  expect(reopened.revision).toBe(model.revision + 1);
  expect(Object.keys(reopened.elements).filter((id) => !model.elements[id]).sort()).toEqual(["checked-s1", "checked-s2", "checked-s3", "checked-s4"]);
  for (const id of Object.keys(model.elements)) expect(reopened.elements[id]).toEqual(model.elements[id]);
  expect(reopened.elements["checked-s4"]).toMatchObject({ levelId: "lower", partition: { level: "Upper" }, end: { x: 1500, y: 1800, z: 6850 }, branches: [] });
});

it("refuses stale, missing or wrong levels, a changed working preview and conflicting native IDs", async () => {
  for (const [changes, reason] of [
    [{ revision: model.revision - 1 }, /revision changed/],
    [{ modelId: "other-copy" }, /revision changed/],
    [{ upperLevelId: "datum" }, /building stories/],
    [{ systemId: "absent" }, /existing pipe system/],
    [{ upperHeight: units.mm(4000) }, /stay within/],
    [{ riserId: "seed" }, /exist|used|same/i],
  ] as const) {
    const result = await preview({ ...changes, stage: true });
    expect(result.batches).toEqual([]);
    expect(result.report?.[0]?.value).toMatchObject({ status: "refused", reason: expect.stringMatching(reason) });
  }
  expect((await preview({}, [], false)).report?.[0]?.value).toMatchObject({ status: "refused", reason: expect.stringMatching(/runs and fittings/) });
  expect((await preview({}, geometryKinds, true)).report?.[0]?.value).toMatchObject({ status: "refused", reason: expect.stringMatching(/other edits/) });
});

it("reports an explicitly requested native terminal fitting and reciprocal port without guessing a branch", async () => {
  const result = await preview({ capEnd: true });
  const evidence = result.report?.[0]?.value;
  expect(evidence).toMatchObject({
    status: "checked", staged: false,
    fittings: [{ id: "checked-f1", type: "cap", frameLevelId: "lower", storyLevelId: "upper",
      ports: [{ port: "a", positionMm: { x: 1500, y: 1800, z: 7850 }, linkedTo: { elementId: "checked-s4", port: "end" } }] }],
  });
  const data = evidence as { runs: readonly { ports: readonly unknown[] }[] };
  expect(data.runs.at(-1)?.ports.at(-1)).toMatchObject({ port: "end", linkedTo: { elementId: "checked-f1", port: "a" } });
  expect(result.batches).toEqual([]);
});
