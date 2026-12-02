/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, equipment, runScript, sliceModel, units, type ScriptDefinition, type StoreyPartCopyReport, type StoreyPartCopySpec } from "../src";

const features = serverProtocol().features;
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sample" });
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const rect = [at(0, 0), at(8, 0), at(8, 6), at(0, 6)];
const duplex = "builtin:duplex-receptacle@1";
const spec: StoreyPartCopySpec = { sourceLevelId: "lower", targetLevelId: "upper", pairs: [{ sourceId: "r1", copyId: "upper-r1" }] };

async function seed(): Promise<ModelState> {
  const empty: ModelState = { modelId: "storey-copy", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const lower = building.level(ctx, { id: "lower", name: "Lower", elevation: units.m(0) });
      building.level(ctx, { id: "upper", name: "Upper", elevation: units.m(3.3) });
      const floor = building.floor(ctx, { id: "slab", level: lower, points: rect, thickness: units.mm(200) });
      const panel = equipment.place(ctx, { id: "panel", level: lower, at: at(1, 1), type: "builtin:panelboard-125-208-1ph@1", mark: "LP-1" });
      equipment.place(ctx, { id: "r1", level: lower, at: at(2, 2), type: duplex, height: units.mm(450), rotationDeg: 90, mark: "R-1" });
      equipment.place(ctx, { id: "r2", level: lower, at: at(3, 3), type: duplex, mark: "R-2" });
      equipment.place(ctx, { id: "hosted", level: lower, at: at(4, 4), type: duplex, onSlab: floor });
      ctx.edit({ type: "create_service_link", linkId: "circuit", sourceId: panel.id, members: [{ elementId: "r1" }, { elementId: "r2" }] });
      ctx.edit({ type: "create_group", groupId: "g1", name: "Original group" });
      ctx.edit({ type: "assign_elements_to_group", groupId: "g1", ids: ["r1"] });
    },
  });
  let built: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, script), { features, pictures: false, onAfterEdits(model) { built = model; } });
  if (!checked.ok || !built) throw new Error("The storey copy fixture did not build.");
  return built;
}

async function run(model: ModelState, options: StoreyPartCopySpec, ids = Object.keys(model.elements)) {
  const script = defineScript({
    kind: "layout",
    reads: { ids },
    parameters: {},
    run(ctx) { ctx.report("Storey copy for review", building.storeyPartCopy(ctx, options)); },
  });
  const output = await execute(model, script);
  if (output.kind !== "edits") throw new Error("Expected an edit-capable script's reports.");
  const result = output.report?.[0]?.value;
  if (!result) throw new Error("No storey report.");
  return { output, report: result as StoreyPartCopyReport };
}

let model: ModelState;
beforeAll(async () => { model = await seed(); });

it("previews exactly one requested source and the actual type, height, and unreconnected references without edits", async () => {
  const { output, report } = await run(model, spec);
  expect(output.batches).toEqual([]);
  expect(report).toMatchObject({
    status: "previewed", scope: "supplied_native_parts_only", sourceLevelId: "lower", targetLevelId: "upper",
    copies: [{ sourceId: "r1", copyId: "upper-r1", sharedTypeId: duplex, position: at(2, 2), heightAboveLevel: units.mm(450), markCleared: true,
      omittedReferenceCount: 2, omittedReferences: [{ kind: "group", id: "g1" }, { kind: "service_link", id: "circuit" }],
    }],
  });
  expect(model.elements["upper-r1"]).toBeUndefined();
});

it("stages the same native command and a checked output changes only the new selected part on the target level", async () => {
  const { output, report } = await run(model, { ...spec, stage: true });
  expect(report.status).toBe("staged");
  expect(output.batches).toHaveLength(1);
  expect(output.batches[0]?.commands).toEqual([{
    type: "copy_elements", ids: ["r1"], newIds: ["upper-r1"], delta: { x: 0, y: 0 },
    storey: { sourceLevelId: "lower", targetLevelId: "upper" },
  }]);
  // The staged script still did not change the original model.
  expect(model.elements["upper-r1"]).toBeUndefined();
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, output, { features, pictures: false, onAfterEdits(model) { after = model; } });
  expect(checked.ok).toBe(true);
  if (!after) throw new Error("Did not get a verified change.");
  const copy = after.elements["upper-r1"];
  expect(copy).toMatchObject({
    kind: "part", typeId: duplex, levelId: "upper", partition: { level: "Upper" },
    position: { x: 2000, y: 2000 }, offsetMm: 450, rotationDeg: 90, mark: "",
  });
  for (const dropped of ["served", "feeds", "links", "groupId", "provenance"]) expect(copy).not.toHaveProperty(dropped);
  expect(Object.keys(after.elements).filter((id) => !model.elements[id])).toEqual(["upper-r1"]);
  for (const id of Object.keys(model.elements)) expect(after.elements[id]).toEqual(model.elements[id]);
  expect(after.connections).toEqual(model.connections);
});

it("does not stage any part when a requested source is unread or one is hosted", async () => {
  const unread = await run(model, { ...spec, stage: true }, ["r1", "lower"]);
  expect(unread.report).toMatchObject({ status: "not_checked", elementIds: ["upper"] });
  expect(unread.output.batches).toEqual([]);
  const hosted = await run(model, { ...spec, stage: true, pairs: [...spec.pairs, { sourceId: "hosted", copyId: "upper-hosted" }] });
  expect(hosted.report).toMatchObject({ status: "refused", elementIds: ["hosted"], reason: expect.stringContaining("mounting plane or curb") });
  expect(hosted.output.batches).toEqual([]);
});

it("rejects a conflicting copy ID or a source from the wrong level", async () => {
  const collision = await run(model, { ...spec, stage: true, pairs: [{ sourceId: "r1", copyId: "r2" }] });
  expect(collision.report).toMatchObject({ status: "refused", elementIds: ["r2"] });
  expect(collision.output.batches).toEqual([]);
  const wrongLevel = await run(model, { ...spec, sourceLevelId: "upper", targetLevelId: "lower", stage: true });
  expect(wrongLevel.report).toMatchObject({ status: "refused", elementIds: ["r1"], reason: expect.stringContaining("not on the selected source level") });
  expect(wrongLevel.output.batches).toEqual([]);
});

it("the actual snapshot rejects a conflicting destination ID that was not in a partial script slice", async () => {
  const ids = ["r1", "lower", "upper"];
  expect(sliceModel(model, { ids }, [], features).elements.hosted).toBeUndefined();
  const { report, output } = await run(model, { ...spec, stage: true, pairs: [{ sourceId: "r1", copyId: "hosted" }] }, ids);
  expect(report).toMatchObject({ status: "staged", readCoverage: "script_slice_only" });
  expect(checkScriptOutput(model, output, { features, pictures: false }).ok).toBe(false);
  expect(model.elements.hosted).toMatchObject({ levelId: "lower", host: { kind: "slab", elementId: "slab" } });
});
