// SPDX-License-Identifier: Apache-2.0
// Read-only. On Showcase compare spare positions 17 and 19 on LP-1, sheet E-101.
import { defineScript, electrical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["service_link"] },
  parameters: {},
  run(ctx) {
    const ratings = electrical.branchRatings(ctx);
    ctx.report("Branch rating sources", {
      defaults: ratings.filter(row => row.source === "default"),
      unknown: ratings.filter(row => row.source === "unknown"),
      spares: ratings.filter(row => row.spare),
    });
  },
});
