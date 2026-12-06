/**
 * Inspect the saved S-301 beam framing schedule on the synthetic Showcase.
 * A total can still be present when a supporting deck's live load is missing.
 * Never substitute zero for an absent result or treat a computed ratio as a check.
 */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "column", "beam", "slab", "component", "part", "part_type", "element_type"] },
  parameters: {},
  run(ctx) {
    const schedule = ctx.model.find("view-sched-beams");
    if (!schedule) {
      ctx.report("Beam deflection input review", { note: "Open the synthetic Showcase to read its S-301 beam schedule." });
      return;
    }
    const rows = documents.scheduleRows(ctx, schedule.id).rows.map(({ element, cells }) => ({
      element,
      mark: cells.mark ?? null,
      liveDeflection: cells.max_live_deflection ?? null,
      totalDeflection: cells.max_deflection ?? null,
      inputStatus: cells.deflection_input_status ?? null,
    }));
    ctx.report("Beam deflection input review", {
      revision: ctx.model.revision,
      sheet: "S-301",
      basis: "Modeled loads only. When live loading is incomplete, any total shown uses known loads only. No design limit is evaluated.",
      rows,
    });
  },
});
