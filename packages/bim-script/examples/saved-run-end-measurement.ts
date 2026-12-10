/** Save and reopen the same exact native run ends on the synthetic Showcase. No model edit is made. */
import { building, defineScript, drafting, routes, units } from "@permitzip/bim-script";


const view = "view-mech-l1";
const alignedId = "sample-anchored-run-gap";
const angleId = "sample-anchored-grid-angle";
const gridIds = ["sample-angle-grid-base", "sample-angle-grid-east", "sample-angle-grid-north"];
const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, ids: ["sa-main-s1", "ra-main-s1", "view-mech-l1", "sample-anchored-run-gap", "sample-anchored-grid-angle",
    "sample-angle-grid-base", "sample-angle-grid-east", "sample-angle-grid-north"] },
  parameters: {
    prepareDrawing: { type: "boolean", label: "Preview two native dimensions on Showcase M-101", default: false },
    reviewDrawing: { type: "boolean", label: "Read the approved saved plan dimensions", default: false },
  },
  run(ctx, { prepareDrawing, reviewDrawing }) {
    if (prepareDrawing && reviewDrawing) throw new Error("First approve the plan dimensions, then review the saved drawing separately.");
    if (prepareDrawing) {
      const level = "L1";
      const starts = [at(6000, 1000), at(7000, 1000), at(6000, 2000)];
      gridIds.forEach((id, i) => building.grid(ctx, { id, level, label: `M-${i + 1}`, from: starts[i]!, to: at(6200 + (i === 1 ? 1000 : 0), i === 2 ? 3000 : 2000) }));
      drafting.dimension(ctx, { view, id: alignedId, kind: "aligned", from: at(10000, 4300), to: at(10000, 4800),
        refs: [{ elementId: "sa-main-s1", anchor: "start" }, { elementId: "ra-main-s1", anchor: "start" }], style: { units: "mm", roundTo: 1 } });
      drafting.dimension(ctx, { view, id: angleId, kind: "angular", points: starts,
        refs: gridIds.map((elementId) => ({ elementId, anchor: "start" })) });
      ctx.note({ publicNote: "Synthetic Showcase evidence: add two referenced dimensions, not model geometry measurements from paper." });
      ctx.label("Draw two anchored Showcase dimensions for review");
      return;
    }
    if (reviewDrawing) {
      for (const id of [alignedId, angleId]) {
        const saved = drafting.savePlanDimension(ctx, id);
        ctx.report(id, saved.kind === "saved" ? { ...saved, readback: drafting.reopenPlanDimension(ctx, saved.receipt) } : saved);
      }
      return;
    }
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
