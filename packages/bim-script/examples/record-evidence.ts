// SPDX-License-Identifier: Apache-2.0
/**
 * List the exact page and cells behind a figure. The script records one
 * synthetic decision citing a PDF page and two worksheet cells that disagree,
 * then reads back every cited source beside the value it supports, with the
 * digest pinned for its bytes. Nothing is opened: a host that holds the
 * originals opens each one only from bytes matching that digest
 * (`mutiny evidence <model> <record> --asset <ref>=<file>`).
 * In hosted Files, choose Workbook evidence and Review stored workbooks.
 * Only an authorized manager can remove an inactive registration there.
 * npm run example -- record-evidence
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { kinds: ["determination"] },
  run(ctx) {
    // Both originals are in packages/bim-script/examples/fixtures.
    const drawing = { assetRef: "g19-synthetic-drawing.pdf", digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35" } as const;
    const sheet = { assetRef: "g19-synthetic-clearances.xlsx", digest: "sha256:6116aa8d98692217daa99673354d31aba08381ff3c8341ccab055ab7e3cc8c51" } as const;
    const id = ctx.decisions.record({
      subject: { kind: "model" }, key: "demo.cited_clearance", title: "Synthetic door clearance", value: 950, unit: "mm",
      decidedBy: "Synthetic reviewer", reasoning: "Read on the drawing; the schedule disagrees and stays cited beside it.",
      inputs: [
        { key: "drawing.clearance", value: 950, unit: "mm", evidence: { ...drawing, reading: "direct", locator: { kind: "pdf_page", page: 2 } } },
        { key: "schedule.clearance", value: 950, unit: "mm", evidence: { ...sheet, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } } },
        { key: "schedule.clearance", value: 900, unit: "mm", evidence: { ...sheet, reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B3" } } },
      ],
    });
    // In hosted Files, choose Workbook evidence and enter the saved record ID.
    const rows = documents.recordEvidence(ctx, id);
    ctx.report("Cited sources", rows.map((row) => `${row.supports}: ${row.assetRef} ${row.where} (${row.digest})`));
    ctx.label("Record " + id + " and list the exact page and cells it cites");
  },
});
