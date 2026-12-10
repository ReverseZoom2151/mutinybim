/** @jest-environment node */
// Backlog G19: from a saved figure, list the exact page or cells behind it, and open a source only from its pinned bytes.
import { DEFAULT_SETTINGS, asRevision, executeCommand, payloadDigest, withUpgradePolicy, type Command, type DocumentEvidenceAnchor, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, openRecordEvidence, recordEvidenceRows, runScript, sliceModel, type RecordEvidenceReaders } from "../src";

const encoder = new TextEncoder();
const pdf = encoder.encode("synthetic two-page drawing");
const workbook = encoder.encode("synthetic clearances workbook");
const page: DocumentEvidenceAnchor = { assetRef: "drawing.pdf", digest: payloadDigest(pdf), reading: "direct", locator: { kind: "pdf_page", page: 2 } };
const cellB2: DocumentEvidenceAnchor = { assetRef: "clearances.xlsx", digest: payloadDigest(workbook), reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } };
const cellB3: DocumentEvidenceAnchor = { ...cellB2, locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B3" } };
const features = Object.values(PROTOCOL_FEATURES);

function savedModel(): ModelState {
  const empty: ModelState = { modelId: "record-evidence", revision: asRevision(4), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const record = {
    type: "record_determination", determinationId: "clearance", subject: { kind: "model" }, key: "demo.clearance", value: 950, unit: "mm",
    reasoning: "Two synthetic sources disagree; both stay cited.", decidedBy: "Synthetic reviewer", confidence: "medium",
    inputs: [
      { key: "drawing", value: 950, unit: "mm", evidence: page },
      { key: "schedule", value: 950, unit: "mm", evidence: cellB2 },
      { key: "schedule", value: 900, unit: "mm", evidence: cellB3 },
    ],
  } as Command;
  const made = withUpgradePolicy(() => true, () => executeCommand(empty, record));
  if (!made.ok) throw new Error(made.error.message);
  return { ...made.model, revision: asRevision(5) };
}

/** Stub readers that remember whether they were asked: a refused file must never be read. */
function readers() {
  const calls: string[] = [];
  const r: RecordEvidenceReaders = {
    pdfPageCount: async (_bytes, at) => { calls.push(`pdf ${at}`); return 2; },
    worksheetCells: (_bytes, sheet, range) => { calls.push(`${sheet}!${range}`); return { [range]: { kind: "number", raw: range === "B2" ? "950" : "900" } }; },
  };
  return { calls, r };
}

describe("documents.recordEvidence: the exact page and cells behind a saved figure", () => {
  it("lists every cited source beside its own value, competing values on separate rows", () => {
    expect(recordEvidenceRows(savedModel(), "clearance").map((r) => [r.supports, r.assetRef, r.where, r.digest])).toEqual([
      ["drawing = 950 mm", "drawing.pdf", "Page 2", page.digest],
      ["schedule = 950 mm", "clearances.xlsx", "Clearances!B2", cellB2.digest],
      ["schedule = 900 mm", "clearances.xlsx", "Clearances!B3", cellB2.digest],
    ]);
  });

  it("a script reads the same rows from the saved model, opening nothing", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { kinds: ["determination"] },
      parameters: {},
      run(ctx) {
        ctx.report("Cited sources", documents.recordEvidence(ctx, "clearance"));
      },
    });
    const out = await runScript(script, { slice: sliceModel(savedModel(), script.manifest.reads, [], features), values: {}, scriptHash: "sha256:record-evidence" });
    const rows = out.report?.find((r) => r.label === "Cited sources")?.value as readonly { supports: string; where: string }[];
    expect(rows.map((r) => `${r.supports} @ ${r.where}`)).toEqual(["drawing = 950 mm @ Page 2", "schedule = 950 mm @ Clearances!B2", "schedule = 900 mm @ Clearances!B3"]);
    expect(rows[0]).not.toHaveProperty("opened");
  });

  it("refuses an unknown record in words that say what to read", async () => {
    expect(() => recordEvidenceRows(savedModel(), "missing")).toThrow("There is no record missing in this model.");
    const script = defineScript({ kind: "layout", reads: { kinds: ["determination"] }, parameters: {}, run(ctx) { documents.recordEvidence(ctx, "missing"); } });
    await expect(runScript(script, { slice: sliceModel(savedModel(), script.manifest.reads, [], features), values: {}, scriptHash: "sha256:record-evidence-missing" }))
      .rejects.toThrow(/There is no record missing in this model\. Read its kind/);
  });

  it("a host opens the cited page and cells only from the exact pinned bytes", async () => {
    const { calls, r } = readers();
    const rows = await openRecordEvidence(savedModel(), "clearance", new Map([["drawing.pdf", pdf], ["clearances.xlsx", workbook]]), r);
    expect(rows.map((row) => row.opened)).toEqual(["exact", "exact", "exact"]);
    expect(rows[0]).toMatchObject({ pageCount: 2 });
    expect(rows[2]).toMatchObject({ cells: { B3: { kind: "number", raw: "900" } } });
    expect(calls).toEqual(["pdf 2", "Clearances!B2", "Clearances!B3"]);
  });

  it("a newer or different file is refused before any reader sees it, and unsupplied ones are only listed", async () => {
    const { calls, r } = readers();
    const newer = encoder.encode("synthetic clearances workbook, revised");
    const rows = await openRecordEvidence(savedModel(), "clearance", new Map([["clearances.xlsx", newer]]), r);
    expect(rows.map((row) => row.opened)).toEqual(["not-requested", "refused", "refused"]);
    expect(rows[1]?.message).toContain("not the exact version the record pinned");
    expect(rows[1]).not.toHaveProperty("cells");
    expect(calls).toEqual([]);
  });

  it("a page the exact PDF does not have is refused", async () => {
    const rows = await openRecordEvidence(savedModel(), "clearance", new Map([["drawing.pdf", pdf]]), { pdfPageCount: async () => 1 });
    expect(rows[0]).toMatchObject({ opened: "refused", message: "This exact PDF does not contain the evidence page." });
  });
});
