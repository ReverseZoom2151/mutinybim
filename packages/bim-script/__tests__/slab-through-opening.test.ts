/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, runScript, sliceModel, units, type ScriptDefinition, type SlabOpeningResult, type SlabOpeningSpec } from "../src";

const FEATURES = serverProtocol().features;
const READS: ScriptReads = { levels: true, kinds: ["slab", "wall"] };
const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
const SIZE = [point(0, 0), point(6000, 0), point(6000, 5000), point(0, 5000)];
const PRIOR = [point(1000, 1000), point(1000, 1500), point(1400, 1500), point(1400, 1000)];
const opening = { slab: "deck", from: point(2000, 2000), to: point(3000, 3500) };

function execute(model: ModelState, script: ScriptDefinition) {
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sample" });
}

async function fixture(tied = false): Promise<ModelState> {
  const head: ModelState = { modelId: "slab-opening-sample", revision: 3 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      building.level(ctx, { id: "L1", name: "Lower", elevation: units.mm(0) });
      building.level(ctx, { id: "L2", name: "Upper", elevation: units.mm(4000) });
      building.floor(ctx, { id: "deck", level: "L2", points: SIZE, holes: [PRIOR], thickness: units.mm(200), baseOffset: units.mm(25), spanDirectionDeg: 90, mark: "D-1" });
      building.floor(ctx, { id: "lower", level: "L1", thickness: units.mm(220), points: [
        point(0, 0), point(6000, 0), point(6000, 5000), point(4000, 5000),
        point(4000, 2000), point(2000, 2000), point(2000, 5000), point(0, 5000),
      ] });
      building.wall(ctx, {
        id: "below", level: "L1", from: point(2200, 2400), to: point(2700, 2400), thickness: units.mm(150),
        ...(tied ? { top: "structure above" as const } : { height: units.mm(3000) }),
      });
    },
  });
  let model: ModelState | undefined;
  const checks = checkScriptOutput(head, await execute(head, setup), { features: FEATURES, pictures: false, onAfterEdits(after) { model = after; } });
  if (!checks.ok || !model) throw new Error("The slab fixture didn't build.");
  return model;
}

async function attempt(model: ModelState, options: SlabOpeningSpec, reads = READS) {
  const script = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) { ctx.report("opening", building.slabThroughOpening(ctx, options)); },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit report.");
  expect(output.report?.[0]?.value).toBeDefined();
  return { output, result: output.report?.[0]?.value as SlabOpeningResult };
}

describe("one native slab through-opening", () => {
  let model: ModelState;
  beforeAll(async () => { model = await fixture(); });

  it("reads exact corners, modeled area and the sole affected source without staging", async () => {
    const snapshot = JSON.stringify(model);
    const { output, result } = await attempt(model, { ...opening, from: opening.to, to: opening.from });
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({
      status: "preview", slabId: "deck", levelId: "L2", area: units.of("area", 1.5, "m2"),
      changedIds: ["deck"], existingHoles: 1,
      outline: [point(2000, 2000), point(2000, 3500), point(3000, 3500), point(3000, 2000)],
    });
    expect(JSON.stringify(model)).toBe(snapshot);
  });

  it("stages one authoritative command and its checked output only appends the new hole", async () => {
    const { result: preview } = await attempt(model, opening);
    if (preview.status !== "preview") throw new Error("The opening can't be previewed.");
    const { output, result } = await attempt(model, { ...opening, mode: "stage", expectedRevision: preview.revision, expectedSlabVersion: preview.slabVersion });
    expect(result.status).toBe("staged");
    expect(output.batches).toHaveLength(1);
    expect(output.batches[0]?.commands).toEqual([expect.objectContaining({ type: "set_element_placement", elementId: "deck" })]);
    let proposed: ModelState | undefined;
    expect(checkScriptOutput(model, output, { features: FEATURES, pictures: false, onAfterEdits(after, changedIds) {
      expect(changedIds).toEqual(["deck"]);
      proposed = after;
    } }).ok).toBe(true);
    const before = model.elements.deck;
    const slab = proposed?.elements.deck;
    if (slab?.kind !== "slab" || slab.placement?.kind !== "area" || before?.kind !== "slab" || before.placement?.kind !== "area") throw new Error("No placed slab.");
    const { holes, ...unchanged } = slab.placement;
    const { holes: previous, ...priorPlacement } = before.placement;
    expect(unchanged).toEqual(priorPlacement);
    expect(holes).toEqual([...(previous ?? []), [{ x: 2000, y: 2000 }, { x: 2000, y: 3500 }, { x: 3000, y: 3500 }, { x: 3000, y: 2000 }]]);
    expect(slab.outline).toEqual(before.outline);
    expect(slab.thickness).toBe(before.thickness);
    expect(slab.values).toEqual(before.values);
    expect(proposed?.elements.lower).toEqual(model.elements.lower);
    expect(proposed?.elements["below-1"]).toEqual(model.elements["below-1"]);
  });

  it.each([
    ["outside", { ...opening, from: point(-100, 2000) }, "strictly inside"],
    ["touching an edge", { ...opening, from: point(0, 2000) }, "strictly inside"],
    ["spanning a notch with all four corners inside", { slab: "lower", from: point(1000, 3500), to: point(5000, 4500) }, "strictly inside"],
    ["overlapping an existing hole", { ...opening, from: point(1200, 1200) }, "overlap"],
    ["touching an existing hole", { ...opening, from: point(1400, 1200) }, "touch"],
    ["zero-width", { ...opening, from: point(3000, 2000) }, "nonzero rectangle"],
    ["unknown slab", { ...opening, slab: "missing" }, "native slab"],
  ] satisfies readonly (readonly [string, SlabOpeningSpec, string])[])("refuses %s before it stages", async (_name, spec, reason) => {
    const { output, result } = await attempt(model, spec);
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining(reason) });
  });

  it("fails closed on omitted records rather than promising there are no dependents", async () => {
    const { output, result } = await attempt(model, opening, { levels: true, ids: ["deck"] });
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining("complete snapshot") });
  });

  it("refuses a sloped slab rather than inferring a plan cut", async () => {
    const before = model.elements.deck;
    if (before?.kind !== "slab" || before.placement?.kind !== "area") throw new Error("No placed slab.");
    const sloped = { ...model, elements: { ...model.elements, deck: { ...before, placement: { ...before.placement, slope: { directionDeg: 0, rise: 0.1 } } } } };
    const { output, result } = await attempt(sloped, opening);
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining("flat slab") });
  });

  it("won't stage after a newer head revision or a newer slab version", async () => {
    const { result: preview } = await attempt(model, opening);
    if (preview.status !== "preview") throw new Error("The opening can't be previewed.");
    for (const [expectedRevision, expectedSlabVersion] of [[preview.revision - 1, preview.slabVersion], [preview.revision, preview.slabVersion + 1]] as const) {
      const { output, result } = await attempt(model, { ...opening, mode: "stage", expectedRevision, expectedSlabVersion });
      expect(output.batches).toEqual([]);
      expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining("Preview the opening again") });
    }
  });

  it("does not stage when a wall would lose the slab supporting its height", async () => {
    const tied = await fixture(true);
    const snapshot = JSON.stringify(tied);
    const { output, result } = await attempt(tied, opening);
    expect(output.batches).toEqual([]);
    expect(result).toMatchObject({ status: "refused", reason: expect.stringContaining("Review their support"), affectedIds: ["below-1"] });
    expect(JSON.stringify(tied)).toBe(snapshot);
    // A wall nearby in the index but outside this opening is not a refusal.
    const disjoint = await attempt(tied, { ...opening, from: point(2900, 2000), to: point(3700, 2700) });
    expect(disjoint.result.status).toBe("preview");
  });
});
