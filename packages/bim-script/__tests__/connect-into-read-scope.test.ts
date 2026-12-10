import { DEFAULT_SETTINGS, type BimElement, type ModelState, asRevision, executeCommand, gatedRecordFeatures, withUpgradePolicy } from "@permitzip/bim-kernel";
import { defineScript, equipment, routes, runScript, scriptRefusalOf, sliceModel, units, type ScriptDefinition } from "@permitzip/bim-script";
import { PROTOCOL_FEATURES, inspectNetwork } from "@permitzip/bim-sync";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import riser from "../examples/plumbing-riser";

installFirstPartyAddOns();

const features = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const empty: ModelState = { modelId: "plumbing-riser", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const ft = units.ft;

function run(model: ModelState, script: ScriptDefinition) {
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sha256:rj03" });
}

type Segment = Extract<BimElement, { kind: "run_segment" }>;
let model: ModelState;
let upperDrain: Segment;

beforeAll(async () => {
  const built = await run(empty, riser);
  // Apply the one edit containing the entire published plumbing-riser example.
  if (built.kind !== "edits") throw new Error("The plumbing-riser example did not produce edits");
  model = empty;
  for (const command of built.batches) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const upperId = Object.values(model.elements).find((element) => element.kind === "level" && element.name === "Level 2")?.id;
  const drain = Object.values(model.elements).find((element): element is Segment =>
    element.kind === "run_segment"
    && element.systemId === "san-1"
    && Math.round(element.start.x) === Math.round(17 * 304.8)
    && element.levelId === upperId,
  );
  if (!drain) throw new Error("The example does not contain its Level 2 sanitary branch");
  upperDrain = drain;
});

function connect(into: string, extra: ScriptDefinition["manifest"]["reads"] = {}) {
  return defineScript({
    kind: "route",
    reads: { levels: true, ...extra },
    parameters: {},
    run(ctx) {
      const lav = equipment.place(ctx, { level: upperDrain.levelId, type: "builtin:plumbing-lavatory@1", at: { x: ft(10), y: ft(4) }, mark: "L-2C" });
      routes.connectInto(ctx, { from: [{ elementId: lav.id, port: "w" }], into });
    },
  });
}

it("names the target and what to read when connecting into an existing run the slice did not load", async () => {
  const error = await run(model, connect(upperDrain.id)).catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain(`${upperDrain.id} isn't in what this script reads`);
  expect((error as Error).message).toContain('Add "run_segment" and "run_fitting" to reads.kinds');
  expect(scriptRefusalOf(error)).toMatchObject({ kernel_code: "element_not_found", element_ids: [upperDrain.id] });
});

it("previews the same fixture connection with the route and its existing fittings in the slice", async () => {
  await expect(run(model, connect(upperDrain.id, { kinds: ["run_segment", "run_fitting"] }))).resolves.toMatchObject({ kind: "edits" });
});

it("does not blame the slice when the named ID was read but does not exist", async () => {
  const missing = "missing-sanitary-branch";
  const error = await run(model, connect(missing, { ids: [missing] })).catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain(`There is no straight run ${missing}`);
  expect((error as Error).message).not.toContain("reads.ids");
  expect(scriptRefusalOf(error)).toMatchObject({ kernel_code: "element_not_found", element_ids: [missing] });
});

it("does not blame the slice when the named record exists but is not a run", async () => {
  const error = await run(model, connect(upperDrain.levelId)).catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(Error);
  expect((error as Error).message).toContain(`There is no straight run ${upperDrain.levelId}`);
  expect((error as Error).message).not.toContain("reads.ids");
});

it("names the height datum separately from the area for the Level 2 drain below the floor", () => {
  expect(inspectNetwork(model, upperDrain.id)?.element).toMatchObject({
    area: "Level 1|Z1|plumbing",
    facts: { height_datum: "Level 2", height_datum_id: upperDrain.levelId, from_ft: "17, 2 at -1 ft" },
  });
});
