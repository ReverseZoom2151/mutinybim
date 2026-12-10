/** @jest-environment node */
// Backlog G19: from a saved figure, open the exact page or cell behind it, and only from the pinned bytes.
// The listing and the digest check are the kit's (packages/bim-script/__tests__/record-evidence.test.ts);
// these tests cover this host's real PDF and XLSX readers and the command itself.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type DocumentEvidenceAnchor, type ModelState } from "@permitzip/bim-kernel";
import { openRecordEvidence } from "@permitzip/bim-script";
import { CLI_EVIDENCE_READERS } from "../src/evidence-open";
import { modelFileText } from "../src/model-file";
import { staticWorkbook } from "../src/workbook";

const ROOT = path.resolve(__dirname, "../../..");
const BIN = path.join(ROOT, "packages/bim-cli/bin/mutiny.mjs");
const pdf = new Uint8Array(readFileSync(path.resolve(__dirname, "../../bim-script/examples/fixtures/g19-synthetic-drawing.pdf")));
const workbook = new Uint8Array(readFileSync(path.resolve(__dirname, "../../bim-script/examples/fixtures/g19-synthetic-clearances.xlsx")));
const sha = (bytes: Uint8Array) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;

const page: DocumentEvidenceAnchor = { assetRef: "drawing.pdf", digest: sha(pdf), reading: "direct", locator: { kind: "pdf_page", page: 2 } };
const cellB2: DocumentEvidenceAnchor = { assetRef: "clearances.xlsx", digest: sha(workbook), reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } };
const cellB3: DocumentEvidenceAnchor = { ...cellB2, locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B3" } };

function savedModel(): ModelState {
  const empty: ModelState = { modelId: "evidence-open", revision: asRevision(4), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const record: Command = {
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

describe("mutiny evidence: the exact page and cells behind a figure", () => {
  it("lists every cited source beside its own value, competing values on separate rows, opening nothing by default", async () => {
    const rows = await openRecordEvidence(savedModel(), "clearance", new Map(), CLI_EVIDENCE_READERS);
    expect(rows.map((r) => [r.supports, r.assetRef, r.where, r.opened])).toEqual([
      ["drawing = 950 mm", "drawing.pdf", "Page 2", "not-requested"],
      ["schedule = 950 mm", "clearances.xlsx", "Clearances!B2", "not-requested"],
      ["schedule = 900 mm", "clearances.xlsx", "Clearances!B3", "not-requested"],
    ]);
  });

  it("opens the cited cells from the exact workbook bytes", async () => {
    const rows = await openRecordEvidence(savedModel(), "clearance", new Map([["clearances.xlsx", workbook]]), CLI_EVIDENCE_READERS);
    expect(rows[0]?.opened).toBe("not-requested");
    expect(rows[1]).toMatchObject({ opened: "exact", cells: { B2: { kind: "number", raw: "950" } } });
    expect(rows[2]).toMatchObject({ opened: "exact", cells: { B3: { kind: "number", raw: "900" } } });
    expect(Object.keys(rows[1]?.cells ?? {})).toEqual(["B2"]);
    expect(Object.keys(rows[2]?.cells ?? {})).toEqual(["B3"]);
  });

  it("refuses a newer or different file instead of reading it", async () => {
    const newer = staticWorkbook([{ name: "Clearances", cells: [["Item", "Clearance mm"], ["Door", 1000]] }]);
    const rows = await openRecordEvidence(savedModel(), "clearance", new Map([["clearances.xlsx", newer]]), CLI_EVIDENCE_READERS);
    expect(rows.slice(1).map((r) => r.opened)).toEqual(["refused", "refused"]);
    expect(rows[1]?.message).toContain("not the exact version the record pinned");
    expect(rows[1]).not.toHaveProperty("cells");
  });

  it("the saved Showcase record reopens only a supplied asset under its pinned reference", async () => {
    const { createShowcaseDemoModel } = await import("@permitzip/bim-first-party/seed");
    const model = createShowcaseDemoModel();
    const id = "det-g019-clearance";
    const wrongRef = await openRecordEvidence(model, id, new Map([["another-workbook.xlsx", workbook]]), CLI_EVIDENCE_READERS);
    expect(wrongRef.map((row) => row.opened)).toEqual(["not-requested", "not-requested", "not-requested"]);
    // The host chooses only the workbook on this request. The CLI subprocess case below
    // exercises the real PDF parser through its ESM runtime.
    const selected = await openRecordEvidence(model, id, new Map([["g19-synthetic-clearances.xlsx", workbook]]), CLI_EVIDENCE_READERS);
    expect(selected[0]).toMatchObject({ opened: "not-requested", where: "Page 2", digest: sha(pdf) });
    expect(selected[1]).toMatchObject({ opened: "exact", cells: { B2: { kind: "number", raw: "950" } } });
    expect(selected[2]).toMatchObject({ opened: "exact", cells: { B3: { kind: "number", raw: "900" } } });
    const replaced = staticWorkbook([{ name: "Clearances", cells: [["Item", "Clearance mm"], ["Door", 950], ["Door", 900], ["Later unrelated edit", 999]] }]);
    const denied = await openRecordEvidence(model, id, new Map([["g19-synthetic-clearances.xlsx", replaced]]), CLI_EVIDENCE_READERS);
    expect(denied.map((row) => row.opened)).toEqual(["not-requested", "refused", "refused"]);
    expect(denied.every((row) => row.cells === undefined)).toBe(true);
  }, 60_000);

  it("an unknown record is refused, not answered with nothing", async () => {
    await expect(openRecordEvidence(savedModel(), "missing", new Map(), CLI_EVIDENCE_READERS)).rejects.toThrow("There is no record missing in this model.");
  });

  it("the actual CLI opens the pinned PDF page, and exits 1 when a supplied file is not the pinned one", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "mutiny-evidence-"));
    const at = (name: string) => path.join(dir, name);
    try {
      writeFileSync(at("m.json"), modelFileText(savedModel()));
      writeFileSync(at("drawing.pdf"), pdf);
      writeFileSync(at("other.pdf"), pdf.subarray(0, -1));
      writeFileSync(at("clearances.xlsx"), workbook);
      const run = (...args: string[]) => spawnSync(process.execPath, [BIN, "evidence", at("m.json"), "clearance", ...args], { cwd: ROOT, encoding: "utf8", timeout: 150_000 });
      const exact = run("--asset", `drawing.pdf=${at("drawing.pdf")}`, "--asset", `clearances.xlsx=${at("clearances.xlsx")}`);
      expect(exact.stderr).not.toContain("Error:");
      expect(exact.status).toBe(0);
      expect(exact.stdout).toContain("drawing = 950 mm — drawing.pdf · Page 2\n  exact bytes, page found in 2");
      expect(exact.stdout).toContain(`schedule = 900 mm — clearances.xlsx · Clearances!B3\n  exact bytes: B3 {"kind":"number","raw":"900"}`);
      const other = run("--asset", `drawing.pdf=${at("other.pdf")}`, "--json");
      expect(other.status).toBe(1);
      expect(JSON.parse(other.stdout)).toMatchObject({ recordId: "clearance", modelRevision: 5, evidence: [{ opened: "refused" }, { opened: "not-requested" }, { opened: "not-requested" }] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 400_000);
});
