/** @jest-environment node */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, equipment, parts, runScript, sliceModel, units,
  type MappedScheduleEvidenceResult, type MappedScheduleEvidenceSpec, type ScheduleEvidenceMapping, type ScriptDefinition } from "../src";

const EMPTY: ModelState = { modelId: "cited-cells", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const features = [...SERVER_FEATURES, "graph:document_evidence"];
const reads = { kinds: ["part", "part_type", "view", "determination"], levels: true };
const execute = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], features), values: {}, scriptHash: "sample" });
const dig = (letter: string) => "sha256:" + letter.repeat(64);

function landing(model: ModelState, out: Awaited<ReturnType<typeof execute>>): ModelState {
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  if (out.batches.length === 0) return model;
  let after: ModelState | undefined;
  const checked = checkScriptOutput(model, out, { features, pictures: false, onAfterEdits(m) { after = m; } });
  if (!checked.ok || !after) throw new Error(JSON.stringify(checked));
  return after;
}
let model: ModelState;
const rows: Record<string, string> = {};
beforeAll(async () => {
  const script = defineScript({
    kind: "layout", reads, parameters: {}, run(ctx) {
      const level = building.level(ctx, { id: "level", name: "Ground", elevation: units.mm(0) });
      const type = "test.o14-box";
      const p = parts.part("Cited quantity", { type: "Standard", category: "generic" });
      p.instanceParam("clearance", { label: "Author entered clearance", kind: "number", unit: "m" });
      p.param("rating", { label: "Type rating", value: 5, unit: "kw" });
      p.box({ length: units.mm(400), width: units.mm(400), height: units.mm(400) });
      ctx.edit({ type: "save_part_types", types: [{ typeId: type, definition: p.build() }] });
      for (const [n, id] of ["p1", "p2", "p3"].entries())
        equipment.place(ctx, { id, level, type, at: { x: units.m(n), y: units.mm(0) }, mark: "M-" + id });
      documents.schedule(ctx, { id: "sched", name: "Cited native table", classes: ["gen.generic_model"],
        columns: ["mark", "clearance", "rating", { id: "derived", kind: "formula", expression: "{clearance} * 2", heading: "Calculated clearance" }] });
      for (const [tag, value, unit, page] of [["a", 900, "mm", 1], ["b", 96, "in", 2], ["c", 2, "kW", 2], ["d", "", "mm", 1]] as const) {
        ctx.decisions.record({ determinationId: tag, subject: { kind: "model" }, key: "drawing.observation." + tag,
          value: "seen", reasoning: "Synthetic proof of two saved originals and exact cell locations.", decidedBy: "Synthetic reviewer",
          inputs: [{ key: "table.clearance", value, unit, evidence: { assetRef: "page-" + tag,
            digest: dig(tag), reading: "direct", locator: { kind: "pdf_page", page, region: { left: 0.1, right: 0.3, top: 0.2, bottom: 0.5 } } } }],
        });
      }
      ctx.decisions.record({ determinationId: "ocr", subject: { kind: "model" }, key: "drawing.unchecked",
        value: "seen", status: "draft", reasoning: "Synthetic unchecked source.", decidedBy: "Synthetic reviewer",
        inputs: [{ key: "table.clearance", value: 950, unit: "mm", evidence: { assetRef: "page-e",
          digest: dig("e"), reading: "ocr_pending", locator: { kind: "pdf_page", page: 1, region: { left: 0.1, right: 0.3, top: 0.2, bottom: 0.5 } } } }],
      });
      for (const row of documents.scheduleRows(ctx, "sched").rows) rows[row.element] = row.key;
    },
  });
  model = landing(EMPTY, await execute(EMPTY, script));
});
const mapping = (partId: string, tag: string, page: number): ScheduleEvidenceMapping => ({ rowKey: rows[partId]!,
  columnId: "clearance", determinationId: tag, inputKey: "table.clearance",
  observed: { assetRef: "page-" + tag, digest: dig(tag), page } });
async function stage(mappings: readonly ScheduleEvidenceMapping[], options: Partial<MappedScheduleEvidenceSpec> = {}, m = model) {
  const output = await execute(m, defineScript({
    kind: "layout", reads, parameters: {}, run(ctx) {
      const result = documents.stageMappedScheduleEvidence(ctx, "sched", { expectedRevision: ctx.model.revision, mappings, ...options });
      if (result.status === "proposed") ctx.note({ publicNote: "Update exactly the selected cited instance fields." });
      ctx.report("Review", result);
    },
  }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  return { result: output.report?.[0]?.value as MappedScheduleEvidenceResult, after: landing(m, output), output };
}
const field = (m: ModelState, id: string) => {
  const el = m.elements[id];
  return el?.kind === "part" ? el.values?.clearance : undefined;
};

it("stages only exact current rows, headings, printed crops and units, then writes only approved instance fields", async () => {
  const chosen = [mapping("p1", "a", 1), mapping("p3", "b", 2)];
  const review = await stage(chosen);
  expect(review.after).toBe(model);
  if (review.result.status !== "staged") throw new Error(JSON.stringify(review.result));
  expect(review.result.receipt.selected).toMatchObject([
    { elementId: "p1", heading: "AUTHOR ENTERED CLEARANCE", priorValue: null, typedValue: { kind: "length", value: 0.9 },
      source: { value: 900, unit: "mm", evidence: { locator: { page: 1, region: { left: 0.1 } } } } },
    { elementId: "p3", priorValue: null, typedValue: { kind: "length", value: expect.closeTo(2.4384, 10) },
      source: { value: 96, unit: "in", evidence: { locator: { page: 2 } } } },
  ]);
  const saved = await stage(chosen, { confirm: review.result.receipt.digest });
  expect(saved.result.status).toBe("proposed");
  expect(field(saved.after, "p1")).toBeCloseTo(0.9);
  expect(field(saved.after, "p3")).toBeCloseTo(2.4384);
  expect(saved.after.elements.p2).toEqual(model.elements.p2);
  expect(saved.after.elements.sched).toEqual(model.elements.sched);
  expect(saved.after.elements.a).toEqual(model.elements.a);
  expect(saved.after.elements.b).toEqual(model.elements.b);
  expect(await stage(chosen, { expectedRevision: model.revision + 1 })).toMatchObject({ result: { status: "withheld" }, after: model });
  expect(await stage(chosen, { confirm: review.result.receipt.digest }, saved.after)).toMatchObject({ result: { status: "withheld" }, after: saved.after });
});

it.each([
  ["computed", () => ({ ...mapping("p3", "b", 2), columnId: "derived" })],
  ["whole type", () => ({ ...mapping("p3", "b", 2), columnId: "rating" })],
  ["conflicting unit", () => mapping("p3", "c", 2)],
  ["blank", () => mapping("p3", "d", 1)],
  ["wrong page", () => mapping("p3", "b", 1)],
  ["wrong input", () => ({ ...mapping("p3", "b", 2), inputKey: "table.other_cell" })],
  ["wrong source digest", () => ({ ...mapping("p3", "b", 2), observed: { ...mapping("p3", "b", 2).observed, digest: dig("c") } })],
  ["unchecked scan", () => ({ ...mapping("p3", "e", 1), determinationId: "ocr" })],
])("withholds the whole batch when a second selected mapping is %s", async (_, bad) => {
  const result = await stage([mapping("p1", "a", 1), bad()]);
  expect(result.result.status).toBe("withheld");
  expect(result.after).toBe(model);
  expect(result.output.batches).toHaveLength(0);
});
