/**
 * @jest-environment node
 *
 * B05: add parameter definitions from one portable part-type library item to
 * the project part type with the same key, as one atomic edit. Only new
 * definitions, only the names asked for; the type's geometry, connectors,
 * existing definitions, type values and tag fields stay, and every placed
 * part keeps its stored values exactly. Anything else refuses the whole edit.
 */
import { DEFAULT_SETTINGS, type ModelState, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { contentHashOf, type PartTypeItem } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, equipment, parts, runScript, sliceModel, units, type ParameterDefinitionsApplied, type ScriptDefinition } from "../src";

const TYPE = "demo.portable_box";
const EMPTY: ModelState = { modelId: "parameter-apply", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const actorScope = { features: SERVER_FEATURES, pictures: false };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

/** The project's revision 1, and the library item's revision 2 with more fields (and one changed unit). */
function definition(next: boolean): PartTypeDefinition {
  const box = parts.part("Portable box", { type: "Standard", category: "generic" });
  box.param("declared_load", { label: "Declared load", value: 10, unit: next ? "w" : "kw" });
  box.instanceParam("crew_note", { label: "Crew note", kind: "text", default: "Pending" });
  if (next) {
    box.instanceParam("review_tag", { label: "Review tag", kind: "text" });
    box.param("rated_power", { label: "Rated power", value: 2, unit: "kw" });
    box.instanceParam("second_crew_note", { label: "Crew note", kind: "text" });
    box.instanceParam("another_review_tag", { label: "review tag", kind: "text" });
  }
  box.box({ length: units.mm(800), width: units.mm(400), height: units.mm(400) });
  const built = box.build();
  // A computed field that reads another new one.
  const typeParams = next ? [...built.typeParams, { name: "needs_power", label: "Power check", kind: "number" as const, formula: "rated_power * 2" }] : built.typeParams;
  return { ...built, typeParams, tagFields: ["mark", "declared_load", "crew_note"] };
}

function item(overrides: Partial<PartTypeItem> = {}): PartTypeItem {
  return { id: "portable.box", revision: 2, key: TYPE, name: "Portable box", definition: definition(true), ...overrides };
}

async function setup(): Promise<ModelState> {
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "level", name: "Ground", elevation: units.mm(0) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: TYPE, definition: definition(false) }] });
      equipment.place(ctx, { id: "p1", level, type: TYPE, at: { x: units.mm(0), y: units.mm(0) }, values: { crew_note: "Installed" } });
      equipment.place(ctx, { id: "p2", level, type: TYPE, at: { x: units.mm(2000), y: units.mm(0) }, values: {} });
    },
  });
  let model: ModelState | undefined;
  const checked = checkScriptOutput(EMPTY, await execute(EMPTY, script), { ...actorScope, onAfterEdits(after) { model = after; } });
  if (!checked.ok || !model) throw new Error("Cannot seed the parameter apply.");
  return model;
}

/** Runs the apply; the model after (when it saved), the receipt, or the words it stopped with. */
async function apply(model: ModelState, source: PartTypeItem | string, names: readonly string[]) {
  const sourceJson = typeof source === "string" ? source : JSON.stringify(source);
  const script = defineScript({
    kind: "layout", reads: { ids: [TYPE, "p1", "p2", "level"] }, parameters: {},
    run(ctx) { ctx.report("Added", parts.applyParameterDefinitions(ctx, { typeId: TYPE, sourceJson, names })); },
  });
  let result: Awaited<ReturnType<typeof execute>>;
  try {
    result = await execute(model, script);
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
  if (result.kind !== "edits") return { error: JSON.stringify(result) };
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, result, { ...actorScope, onAfterEdits(m) { after = m; } });
  if (!checked.ok) return { error: JSON.stringify(checked) };
  return { after, receipt: result.report?.[0]?.value as ParameterDefinitionsApplied, batches: result.batches };
}

const typeOf = (m: ModelState | undefined) => (m?.elements[TYPE] as unknown as { definition: PartTypeDefinition }).definition;

let model: ModelState;
beforeAll(async () => { model = await setup(); });

it("adds only the named new definitions in one edit and leaves the rest of the type and every placed part as they were", async () => {
  const source = item();
  const contentHash = contentHashOf({ type: "part_type", body: source });
  const { after, receipt, batches, error } = await apply(model, { ...source, contentHash }, ["review_tag", "rated_power"]);
  expect(error).toBeUndefined();
  expect(batches).toHaveLength(1);
  expect(receipt).toEqual({
    typeId: TYPE,
    source: { itemId: "portable.box", key: TYPE, revision: 2, contentHash, itemHash: "matches" },
    added: [
      { name: "review_tag", fieldKey: "param.review_tag", binding: "instance", label: "Review tag", kind: "text", unit: null, typeValueCarried: false },
      { name: "rated_power", fieldKey: "param.rated_power", binding: "type", label: "Rated power", kind: "number", unit: "kw", typeValueCarried: true },
    ],
    kept: { typeParams: 1, instanceParams: 1, placedPartValues: "unchanged" },
  });
  const before = typeOf(model);
  const now = typeOf(after);
  expect(now.instanceParams.map((p) => p.name)).toEqual(["crew_note", "review_tag"]);
  expect(now.typeParams.map((p) => p.name)).toEqual(["declared_load", "rated_power"]);
  // The changed unit on declared_load and the rest of revision 2 did not come along.
  expect(now.typeParams[0]).toEqual(before.typeParams[0]);
  expect(now.typeValues).toEqual({ ...before.typeValues, rated_power: 2 });
  expect(now.tagFields).toEqual(before.tagFields);
  const { typeParams: _a, instanceParams: _b, typeValues: _c, ...restAfter } = now;
  const { typeParams: _d, instanceParams: _e, typeValues: _f, ...restBefore } = before;
  expect(restAfter).toEqual(restBefore);
  // Placed parts: exactly the stored values they had.
  for (const id of ["p1", "p2"]) expect((after?.elements[id] as unknown as { values: unknown }).values).toEqual((model.elements[id] as unknown as { values: unknown }).values);
});

it("refuses the whole edit, in words, for anything outside new definitions", async () => {
  const cases: [PartTypeItem | string, string[], RegExp][] = [
    [item(), ["review_tag", "declared_load"], /declared_load is already on demo\.portable_box/],
    [item(), ["crew_note"], /already on demo\.portable_box/],
    [item(), ["not_declared"], /not_declared is not declared in the library item/],
    [item(), ["second_crew_note"], /same label "Crew note" as crew_note/],
    [item(), ["review_tag", "another_review_tag"], /same label "review tag" as review_tag/],
    [item(), ["needs_power"], /needs_power is computed from rated_power, which demo\.portable_box does not have\. Add it in the same edit/],
    [item({ key: "demo.other_box" }), ["review_tag"], /for type demo\.other_box, not demo\.portable_box/],
    [{ ...item(), contentHash: `sha256:${"0".repeat(64)}` } as PartTypeItem, ["review_tag"], /does not match its stated hash/],
    ["{ not json", ["review_tag"], /not valid part-type library JSON/],
    [item(), [], /name the parameter definitions to add/],
  ];
  for (const [source, names, words] of cases) {
    const { error, after } = await apply(model, source, names);
    expect(after).toBeUndefined();
    expect(error).toMatch(/Nothing added/);
    expect(error).toMatch(words);
  }
});

it("a formula that depends on another new definition goes in when both are added together", async () => {
  const { error, receipt } = await apply(model, item(), ["rated_power", "needs_power"]);
  expect(error).toBeUndefined();
  expect(receipt?.added.map((a) => a.name)).toEqual(["rated_power", "needs_power"]);
});
