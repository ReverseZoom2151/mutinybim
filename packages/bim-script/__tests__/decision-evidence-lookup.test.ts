/** @jest-environment node */
import { DEFAULT_SETTINGS, executeCommand, GRAPH_DETERMINATIONS_FEATURE, withUpgradePolicy, type Command, type InputRef, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, runScript, sliceModel, type ScriptDecisionEvidenceRequest } from "../src";

const FEATURES = [GRAPH_DETERMINATIONS_FEATURE, "graph:document_evidence"];
const NOTES = "private note for the test";
const INPUT = "non-disclosed measured value";
const id = "exact-determination";
const unrelated = "unrelated-determination";
const direct: InputRef = { key: "sixth.source", value: INPUT, evidence: { reading: "direct", assetRef: "synthetic-worksheet",
  digest: "sha256:" + "a".repeat(64), locator: { kind: "worksheet_cells", sheet: "Clearances", range: "$B$2" } } };
const ocr: InputRef = { key: "ocr", evidence: { reading: "ocr_pending", assetRef: "synthetic-pdf", digest: "sha384:" + "b".repeat(96),
  locator: { kind: "pdf_page", page: 2, region: { left: 0.1, top: 0.2, right: 0.3, bottom: 0.4 } } } };

function command(m: ModelState, cmd: Command) {
  const res = withUpgradePolicy((id) => FEATURES.includes(id), () => executeCommand(m, cmd));
  if (!res.ok) throw new Error(res.error.message);
  return res.model;
}

function model(): ModelState {
  const blank: ModelState = { modelId: "exact-lookup", revision: 74 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const level = command(blank, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const body = { subject: { kind: "model" }, key: "demo.evidence", value: 900, reasoning: "Synthetic only",
    publicNote: "public note for the test", privateNote: NOTES, decidedBy: "Synthetic reviewer", confidence: "high" } as const;
  const m = command(level, { type: "record_determination", determinationId: id, ...body, status: "draft", inputs: [
    { ...direct, key: "prefix" }, { ...direct, key: "prefix.extra" }, { ...direct, key: "duplicate" }, { ...ocr, key: "duplicate" },
    { key: "unanchored", value: 904, unit: "mm" }, direct, ocr,
  ] });
  return command(m, { type: "record_determination", determinationId: unrelated, ...body, inputs: [{ ...direct, key: "only-other" }] });
}

const req = (inputKey: string, expectedBaseRevision = 74, determinationId = id): ScriptDecisionEvidenceRequest =>
  ({ inputKey, expectedBaseRevision, determinationId });
async function lookup(ids: readonly string[], requests: readonly ScriptDecisionEvidenceRequest[], allowPrivate: boolean) {
  const m = model();
  const reads = { ids: [...ids] };
  const out = await runScript(defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) { ctx.report("locators", requests.map((r) => ctx.decisions.evidence(r))); },
  }), { slice: sliceModel(m, reads, [], FEATURES, {}, { includePrivateNotes: allowPrivate }), values: {}, scriptHash: "exact-evidence-lookup" });
  const result = out.report?.[0]?.value;
  expect(JSON.stringify(result)).not.toContain(NOTES);
  expect(JSON.stringify(result)).not.toContain(INPUT);
  expect(JSON.stringify(result)).not.toContain("public note for the test");
  return result;
}

it.each([false, true])("returns one exact locator with no note or input payload even when private notes are authorized (%s)", async (allowPrivate) => {
  const results = await lookup([id], [req("sixth.source"), req("ocr")], allowPrivate);
  expect(results).toEqual([
    { state: "found", baseRevision: 74, basis: "model_revision", determinationId: id, inputKey: "sixth.source",
      anchor: { ...direct.evidence, locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } } },
    { state: "found", baseRevision: 74, basis: "model_revision", determinationId: id, inputKey: "ocr", anchor: ocr.evidence },
  ]);
  expect(JSON.stringify(results).length).toBeLessThan(800);
});

it("refuses stale, out-of-read, prefix-only, duplicate and unanchored requests without querying anything else", async () => {
  const results = await lookup([id], [req("sixth.source", 73), req("only-other", 74, unrelated), req("missing", 74, "bogus"),
    req("sixth"), req("duplicate"), req("unanchored"), req("a".repeat(201))], false);
  expect(results).toMatchObject([
    { state: "unavailable", code: "stale_revision", baseRevision: 74, next: expect.any(String) },
    { state: "unavailable", code: "outside_reads", next: expect.any(String) },
    { state: "unavailable", code: "outside_reads", next: expect.any(String) },
    { state: "unavailable", code: "input_not_found" },
    { state: "unavailable", code: "input_ambiguous" },
    { state: "unavailable", code: "no_document_locator" },
    { state: "unavailable", code: "invalid_request" },
  ]);
  expect(JSON.stringify(results)).not.toContain("synthetic-");
});
