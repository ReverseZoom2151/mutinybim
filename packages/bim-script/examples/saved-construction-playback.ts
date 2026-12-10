// SPDX-License-Identifier: Apache-2.0
import { defineScript, schedule } from "@permitzip/bim-script";

/** No authored dates or values are changed. This reports synthetic Showcase, not field observations. */
export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { day: { type: "text", label: "Planned day (YYYY-MM-DD)", default: "2027-01-15", maxLength: 10 } },
  run(ctx, { day }) {
    const result = schedule.playbackEvidence(ctx, day);
    if (result.status !== "reviewed") { ctx.report("Saved construction playback", result); return; }
    const selected = ["stage-campus-b-shell", "stage-campus-b-mep", "stage-campus-b-cx", "stage-campus-phase3-future"];
    ctx.report("Saved construction playback", {
      snapshot: result.snapshot,
      plannedDay: result.planned.date,
      planned: result.planned.stages.filter(({ id }) => selected.includes(id)).map(({ id, state, workWindow, elementIds }) => ({ id, state, workWindow, members: elementIds.length })),
      undated: result.planned.undatedStageIds.filter((id) => selected.includes(id)),
      percentagesInSavedModel: result.recorded.filter(({ stageId }) => selected.includes(stageId)),
      note: "Saved percentages are not verified site observations for the selected planned day.",
    });
  },
});
