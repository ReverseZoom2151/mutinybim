// SPDX-License-Identifier: Apache-2.0
import { checks, defineScript } from "@permitzip/bim-script";

// Paste synthetic milestone and pose JSON as quoted script literals, not tool text parameters.
const milestoneJson = "";
const registrationJson = "";

export default defineScript({
  kind: "layout",
  reads: { ids: ["w-l1-s-west"] },
  parameters: {},
  run(ctx) {
    ctx.label("Review the pose without implying a field observation");
    if (!milestoneJson || !registrationJson) {
      ctx.report("Field coverage", "Open the saved native member and supply its milestone and registration. Capture bytes are only checked in the local coverage command.");
      return;
    }
    const result = checks.fieldCoveragePose(ctx, { milestone: JSON.parse(milestoneJson), plan: JSON.parse(registrationJson) });
    ctx.report("Saved pose only", result);
  },
});
