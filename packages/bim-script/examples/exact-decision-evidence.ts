/** Reopen the fifth source locator with a bounded read of one known determination. */
import { defineScript } from "@permitzip/bim-script";

const determinationId = "det-script-source-lookup";
const inputKey = "schedule.clearance";

export default defineScript({
  kind: "layout",
  reads: { ids: ["det-script-source-lookup"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find(determinationId)) {
      ctx.decisions.record({
        determinationId, subject: { kind: "model" }, key: "demo.source_lookup", value: 900, unit: "mm",
        title: "Synthetic evidence locator fixture", decidedBy: "Synthetic reviewer",
        reasoning: "Keep one synthetic schedule reading and four drawing locators for bounded review.",
        inputs: [
          ...[0.1, 0.3, 0.5, 0.7].map((left, index) => ({ key: `drawing.region-${index + 1}`, evidence: {
            assetRef: "g19-synthetic-drawing.pdf", digest: "sha256:3aa0540e0bc814c2abc5cba1f3f72d05ce1331b209602f7cffd44862d17d3b35",
            reading: "direct" as const, locator: { kind: "pdf_page" as const, page: 2, region: { left, top: 0.2, right: left + 0.15, bottom: 0.32 } },
          } })),
          { key: inputKey, value: 900, unit: "mm", evidence: { assetRef: "g19-synthetic-clearances.csv",
            digest: "sha256:939dc5645ced5464625ae4c908b63f5ad0a09ba10953936da8b324b1127f6c92",
            reading: "direct", locator: { kind: "worksheet_cells", sheet: "Clearances", range: "B2" } } },
        ],
      });
      ctx.label("Prepare a synthetic exact-source review");
    }

    ctx.report("Exact source locator", ctx.decisions.evidence({ determinationId, inputKey, expectedBaseRevision: ctx.model.revision }));
  },
});
