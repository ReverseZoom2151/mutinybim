import { defineScript, documents } from "@permitzip/bim-script";

const region = (left: number, top: number) => ({
  kind: "pdf_page", page: 1, region: { left, top, right: left + 0.1, bottom: top + 0.05 },
});
const confirmed = (left: number, top: number, date: string) => ({
  state: "confirmed", locator: region(left, top), date, reviewRef: "synthetic-axis-review",
});

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // Illustrative source only. The CLI must verify real PDF bytes and page bounds.
    const report = documents.reviewPdfGantt({
      format: "mutiny-pdf-gantt-layout-v1",
      source: { assetRef: "program-synthetic", digest: "sha512:" + "0".repeat(128) },
      rows: [
        { id: "survey", label: "Survey", start: confirmed(0.2, 0.2, "2026-02-02"), endExclusive: confirmed(0.5, 0.2, "2026-02-09") },
        { id: "delivery", label: "Equipment delivery", start: confirmed(0.2, 0.3, "2026-02-09"), endExclusive: { state: "pending", locator: region(0.5, 0.3) } },
      ],
    });
    ctx.report("Manual PDF Gantt declarations (PDF not checked)", report);
  },
});
