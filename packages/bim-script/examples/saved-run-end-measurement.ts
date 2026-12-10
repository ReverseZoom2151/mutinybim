/** Save and reopen the same exact native run ends on the synthetic Showcase. No model edit is made. */
import { defineScript, routes } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["sa-main-s1", "ra-main-s1"] },
  parameters: {},
  run(ctx) {
    const first = { elementId: "sa-main-s1", end: "start" } as const;
    const second = { elementId: "ra-main-s1", end: "start" } as const;
    const receipt = routes.saveEndMeasurement(ctx, first, second);
    if (!receipt) {
      ctx.report("Saved run-end measurement", { note: "Open the saved synthetic Showcase with both native duct runs." });
      return;
    }
    const reopened = routes.reopenEndMeasurement(ctx, receipt);
    ctx.report("Saved run-end measurement", {
      receipt, reopened, quantities: { distance: "m", inPlan: "m", elevationDifference: "m", angleIntoRuns: "rad" },
    });
  },
});
