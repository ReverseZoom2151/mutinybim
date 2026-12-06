/**
 * Read the synthetic Showcase's G2-B4 beam row as the native sheet prints it.
 * The evidence carries the calculation run key and base revision. It does
 * not adopt criteria, authorize an edit, or stand in for engineering review.
 */
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["struct.beam_sheet_evidence"] },
  parameters: {},
  run(ctx) {
    if (!ctx.model.find("sheet-s301")) {
      ctx.report("Beam sheet evidence", { note: "Open the synthetic Showcase to read S-301." });
      return;
    }
    const result = ctx.calc({
      calc: "struct.beam_sheet_evidence",
      inputs: { beam_id: "bm-l2-b4", sheet_id: "sheet-s301", schedule_view_id: "view-sched-beams", expected_base_revision: ctx.model.revision },
    });
    if (!result.ok) throw new Error(result.reason);
    ctx.report("Beam sheet evidence", {
      runKey: result.run.runKey,
      evidence: result.run.detail,
      issues: result.run.issues,
    });
  },
});
