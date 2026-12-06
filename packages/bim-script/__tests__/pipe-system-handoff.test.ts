/** @jest-environment node */
import { DEFAULT_SETTINGS, applyChangeset, diagramSelectionIndex, evaluateDiagram, planCommit, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, routes, runScript, sliceModel, units, type PipeSystemHandoffSpec } from "../src";

installFirstPartyAddOns();
const features = new Set<string>(SERVER_FEATURES);
const empty: ModelState = { modelId: "pipe-handoff", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const size = { shape: "pipe", nominalMm: 25.4, material: "copper" } as const;
const system = { id: "water", kind: "domestic_cold_water" } as const;

function save(model: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy((feature) => features.has(feature), () => planCommit(model, [], {
    idempotencyKey: `test-${model.revision}`, baseRevision: model.revision,
    actor: { id: "handoff-reviewer", name: "Synthetic handoff reviewer", kind: "human" }, command,
  }, () => "2026-12-06T00:00:00.000Z", []));
  if (!d.ok) throw new Error(d.error.message);
  return applyChangeset(model, d.changeset);
}

let saved: ModelState;
beforeAll(() => {
  const commands: Command[] = [
    { type: "create_level", levelId: "base", name: "Base", elevationMm: 0 },
    { type: "create_level", levelId: "upper", name: "Upper", elevationMm: 3300 },
    { type: "route_run", idPrefix: "trunk", levelId: "base", domain: "pipe", size, system,
      elevationMm: 300, points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }] },
    { type: "route_run", idPrefix: "upper", levelId: "upper", domain: "pipe", size, system,
      elevationMm: 800, points: [{ x: 4000, y: 0 }, { x: 8500, y: 0 }] },
    { type: "route_run", idPrefix: "foreign-system", levelId: "base", domain: "pipe", size,
      system: { id: "hot-water", kind: "domestic_hot_water" }, elevationMm: 300,
      points: [{ x: 0, y: 6200 }, { x: 3000, y: 6200 }] },
    { type: "create_view", viewId: "iso", name: "Water isometric", viewType: "detail",
      props: { diagram: { kind: "plumbing_isometric", hints: { systemKinds: ["domestic_cold_water"] } } } },
  ];
  saved = JSON.parse(JSON.stringify(commands.reduce(save, empty))) as ModelState;
});

const kinds = ["view", "run_segment", "run_fitting", "mep_system", "part", "part_type"];
async function read(model: ModelState, overrides: Partial<PipeSystemHandoffSpec> = {}, readsKinds = kinds, pending = false) {
  const spec = { modelId: model.modelId, revision: model.revision, systemId: "water", diagramId: "iso", pipeIds: ["trunk-s1", "upper-s1"], ...overrides };
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: readsKinds }, parameters: {},
    run(ctx) {
      if (pending) building.level(ctx, { name: "Preview only", elevation: units.ft(50) });
      ctx.report("Pipe scope handoff", routes.reviewPipeSystemHandoff(ctx, spec));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), scriptHash: "riser-handoff", values: {} });
  if (result.kind !== "edits") throw new Error(JSON.stringify(result));
  if (!pending) expect(result.batches).toEqual([]);
  return result.report?.[0]?.value;
}

function readDigests(value: unknown) {
  return value as { system: { engineeringBasisDigest: string }; items: { id: string; geometryDigest: string; diagramDigest: string }[] };
}

it("retains native schematic selection IDs, level/world position and drawn quantity without a stock claim", async () => {
  const value = await read(saved);
  expect(value).toMatchObject({
    status: "selected_handoff", revision: saved.revision, scope: "named_native_segments_only",
    notEvaluated: expect.arrayContaining(["fabrication_cut_length", "rates_and_procurement", "rendered_plan_or_3d_file"]),
    items: [
      { id: "trunk-s1", status: "identified_in_diagram", nativeGeometry: { levelId: "base", startMm: { z: 300 } },
        quantity: { kind: "modeled_axis_length", value: 3, unit: "m" }, diagramEntries: ["piece:trunk-s1"] },
      { id: "upper-s1", status: "identified_in_diagram", nativeGeometry: { levelId: "upper", startMm: { z: 4100 } },
        quantity: { kind: "modeled_axis_length", value: 4.5, unit: "m" }, diagramEntries: ["piece:upper-s1"] },
    ],
  });
  const view = saved.elements.iso;
  if (view?.kind !== "view") throw new Error("Missing synthetic isometric.");
  const evaluation = evaluateDiagram(saved.elements, view);
  if (!evaluation) throw new Error("No held diagram evaluation.");
  expect(diagramSelectionIndex(evaluation).entry("piece:trunk-s1")?.modelIds).toEqual(["trunk-s1"]);
});

it("separates a demand-basis change from a level-only geometry change and keeps unaffected rows stable", async () => {
  const first = readDigests(await read(saved));
  const demand = save(saved, { type: "set_system_design", systemId: "water", design: { pipe: { demandCurve: "ashrae_a" } } });
  const changed = readDigests(await read(demand));
  expect(changed.system.engineeringBasisDigest).not.toBe(first.system.engineeringBasisDigest);
  expect(changed.items.map((row) => row.geometryDigest)).toEqual(first.items.map((row) => row.geometryDigest));
  expect(changed.items.map((row) => row.diagramDigest)).toEqual(first.items.map((row) => row.diagramDigest));

  const raised = save(demand, { type: "update_level", levelId: "upper", elevationMm: 3500 });
  const after = await read(raised);
  const updated = readDigests(after);
  expect(updated.items[0]?.geometryDigest).toBe(changed.items[0]?.geometryDigest);
  expect(updated.items[1]?.geometryDigest).not.toBe(changed.items[1]?.geometryDigest);
  expect(after).toMatchObject({ items: [{}, { nativeGeometry: { startMm: { z: 4300 } }, quantity: { value: 4.5, unit: "m" } }] });
});

it("does not retarget missing, different-system and stale records or fill a partial diagram from names", async () => {
  expect(await read(saved, { pipeIds: ["foreign-system-s1", "nothing"] })).toMatchObject({
    status: "partial", items: [{ status: "different_system" }, { status: "unread_or_not_pipe" }],
  });
  expect(await read(saved, { revision: saved.revision - 1 })).toMatchObject({ status: "unavailable" });
  expect(await read(saved, { diagramId: "Water isometric" })).toMatchObject({ status: "unavailable" });
  expect(await read(saved, {}, ["run_segment"])).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/complete saved model/) });
  expect(await read(saved, {}, kinds, true)).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/working edits/) });
});
