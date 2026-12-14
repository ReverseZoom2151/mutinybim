/** @jest-environment node */
import { DEFAULT_SETTINGS, roundBore, applyChangeset, planCommit, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checks, defineScript, runScript, sliceModel, units, type PipeSlabCrossingSpec } from "../src";

installFirstPartyAddOns();
const features = new Set<string>(SERVER_FEATURES);
const empty: ModelState = { modelId: "crossing-evidence", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function save(head: ModelState, command: Command): ModelState {
  const d = withUpgradePolicy((feature) => features.has(feature), () => planCommit(head, [], {
    idempotencyKey: `test-${head.revision}`, baseRevision: head.revision,
    actor: { id: "crossing-reviewer", name: "Synthetic crossing reviewer", kind: "human" }, command,
  }, () => "2026-12-06T00:00:00.000Z", []));
  if (!d.ok) throw new Error(d.error.message);
  return applyChangeset(head, d.changeset);
}

const ring = (x0: number, x1: number, y0: number, y1: number) => [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
const hostOutline = ring(0, 4000, 0, 4000);
const opening = ring(1850, 2150, 1800, 2200).reverse();
const size = { shape: "pipe", nominalMm: 25.4, material: "copper" } as const;

let saved: ModelState;
beforeAll(() => {
  const cmds: Command[] = [
    { type: "create_level", levelId: "base", name: "Base", elevationMm: 500 },
    { type: "create_level", levelId: "deck-level", name: "Deck level", elevationMm: 4000 },
    { type: "create_element", kind: "slab", elementId: "deck", levelId: "deck-level", placement: { kind: "area", outline: hostOutline, holes: [opening] }, size: { thicknessMm: 200 } },
  ];
  for (const [prefix, y] of [["sloping", 2000], ["solid", 1000], ["touch-opening", 1800], ["outside", 5500]] as const) {
    cmds.push({ type: "route_run", idPrefix: prefix, levelId: "base", domain: "pipe", size,
      system: { id: "sample-water", kind: "domestic_cold_water" }, elevationMm: 2500, riseStyle: "45",
      ...(prefix === "solid" ? { capEnd: true } : {}),
      points: [{ x: 1100, y, elevationMm: 4500 }, { x: 3100, y }] });
  }
  cmds.push({ type: "route_run", idPrefix: "parallel", levelId: "base", domain: "pipe", size,
    system: { id: "sample-water", kind: "domestic_cold_water" }, elevationMm: 3400,
    points: [{ x: 1000, y: 3000 }, { x: 3000, y: 3000 }] });
  saved = JSON.parse(JSON.stringify(cmds.reduce(save, empty))) as ModelState;
});

async function report(model: ModelState, pipeId: string, changes: Partial<PipeSlabCrossingSpec> = {}, pending = false) {
  const spec = { modelId: model.modelId, revision: model.revision, slabId: "deck", pipeId, ...changes };
  const script = defineScript({
    kind: "layout", reads: { levels: true, ids: [spec.slabId, spec.pipeId] }, parameters: {},
    run(ctx) {
      if (pending) building.level(ctx, { name: "Preview only", elevation: units.ft(50) });
      ctx.report("Selected crossing", checks.reviewPipeSlabCrossing(ctx, spec));
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), scriptHash: "crossing-review", values: {} });
  if (result.kind !== "edits") throw new Error(JSON.stringify(result));
  if (!pending) expect(result.batches).toEqual([]);
  return result.report?.[0]?.value;
}

it("checks independent world coordinates at the two saved slab faces through an authored opening", async () => {
  const value = await report(saved, "sloping-s1");
  expect(value).toMatchObject({
    status: "axis_through_modeled_opening", basis: "authored_centerline_only", modelId: saved.modelId, revision: saved.revision,
    slab: { id: "deck", levelId: "deck-level", version: saved.elements.deck?.version },
    pipe: { id: "sloping-s1", levelId: "base", startLink: null, endLink: null },
    lowerFaceMm: { x: 1900, y: 2000, z: 3800 }, upperFaceMm: { x: 2100, y: 2000, z: 4000 },
    notEvaluated: expect.arrayContaining(["pipe_body_and_insulation", "sleeve_and_firestop", "permission_to_cut"]),
  });
});

it("distinguishes solid, opening edge, outside and partial axis, and identifies but does not measure a fitting", async () => {
  expect(await report(saved, "solid-s1")).toMatchObject({
    status: "axis_through_slab_material", pipe: { endLink: { elementId: "solid-f1", port: "a" } },
    notEvaluated: expect.arrayContaining(["fitting_geometry"]),
  });
  expect(await report(saved, "touch-opening-s1")).toMatchObject({ status: "opening_edge_or_mixed" });
  expect(await report(saved, "outside-s1")).toMatchObject({ status: "outside_slab_footprint" });
  const partial = await report(saved, "parallel-s1");
  expect(partial).toMatchObject({ status: "partial_or_parallel_axis" });
  expect(partial).not.toHaveProperty("lowerFaceMm");
  expect(await report(saved, "solid-f1")).toMatchObject({ status: "unavailable" });
});

it("follows a saved level change without following the old receipt or moving the selected pipe", async () => {
  const next = save(saved, { type: "update_level", levelId: "deck-level", elevationMm: 4300 });
  expect(next.elements["sloping-s1"]).toEqual(saved.elements["sloping-s1"]);
  const latest = await report(next, "sloping-s1");
  expect(latest).toMatchObject({ status: "axis_through_slab_material", lowerFaceMm: { x: 2200, z: 4100 }, upperFaceMm: { x: 2400, z: 4300 } });
  expect(await report(next, "sloping-s1", { revision: saved.revision })).toMatchObject({ status: "unavailable" });
  expect(await report(next, "sloping-s1", { modelId: "another-branch" })).toMatchObject({ status: "unavailable" });
  expect(await report(next, "sloping-s1", {}, true)).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/before editing/) });
});

it("does not translate a missing source or unsupported host offset to clear", async () => {
  expect(await report(saved, "not-present")).toMatchObject({ status: "unavailable" });
  const deck = saved.elements.deck;
  if (deck?.kind !== "slab" || deck.placement?.kind !== "area") throw new Error("Missing deck.");
  const nonflat = { ...saved, elements: { ...saved.elements, deck: { ...deck, placement: { ...deck.placement, offsetMm: 80 } } } };
  expect(await report(nonflat, "sloping-s1")).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/offsets/) });
});

it("checks multiple bores and refuses crossings between openings or at their edges", async () => {
  const deck = saved.elements.deck;
  if (deck?.kind !== "slab" || deck.placement?.kind !== "area") throw new Error("Missing deck.");
  const holes = [roundBore({ x: 2000, y: 1000 }, 400), roundBore({ x: 2000, y: 2000 }, 400)];
  const model = save(saved, { type: "set_element_placement", elementId: deck.id, placement: { ...deck.placement, outline: hostOutline, holes } });
  expect(await report(model, "sloping-s1")).toMatchObject({ status: "axis_through_modeled_opening" });
  expect(await report(model, "solid-s1")).toMatchObject({ status: "axis_through_modeled_opening" });
  const split = save(saved, { type: "set_element_placement", elementId: deck.id, placement: { ...deck.placement, outline: hostOutline,
    holes: [roundBore({ x: 1900, y: 2000 }, 120), roundBore({ x: 2100, y: 2000 }, 120)] } });
  expect(await report(split, "sloping-s1")).toMatchObject({ status: "opening_edge_or_mixed" });
});
