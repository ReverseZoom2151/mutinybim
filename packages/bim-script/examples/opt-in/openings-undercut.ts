// SPDX-License-Identifier: Apache-2.0
import { defineScript } from "@permitzip/bim-script";

// Run on the Showcase model with the Openings add-on pinned.
// On OP-101 the made-up rated door OP-1 deliberately has no measurement.
export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "element_type"] },
  parameters: {},
  run(ctx) {
    // Omit declared and nothing is judged against a limit. A firm may instead
    // provide its applicable maximum with value, unit and source for this door.
    ctx.report("OP-1 bottom clearance", ctx.read("openings.undercut", { elementId: "op-door-1" }));
  },
});
