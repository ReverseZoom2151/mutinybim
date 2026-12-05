/** Read two native Showcase electrical endpoints. The service and cost evidence here is deliberately unresolved. */
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { ids: ["lp-1", "hp-1", "utility-page"], levels: true },
  parameters: {},
  run(ctx) {
    const source = { underlayId: "utility-page", digest: "sha256:" + "1".repeat(64), locator: "Synthetic service drawing, match line" };
    ctx.report("Utility demarcation and missing evidence", electrical.utilityBoundary(ctx, {
      boundary: { identifier: "Synthetic service point", endpoint: { partId: "hp-1", connectorId: "feeder" },
        utilitySide: "Review upstream works", customerSide: "Review receiving equipment", source },
      receiving: { partId: "lp-1", connectorId: "feeder" },
      requiredInputs: [{ id: "route", description: "Utility route and stated scope" }, { id: "charge", description: "Utility charge reference", source }],
    }));
  },
});
