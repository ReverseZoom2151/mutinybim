// SPDX-License-Identifier: Apache-2.0
// Read-only on the Showcase with Openings and Door detailer pinned.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "element_type", "service_catalog"] },
  parameters: {},
  run(ctx) {
    for (const elementId of ["dd-door-1", "dd-door-2", "dd-door-8", "dd-door-9"]) {
      ctx.report(elementId, ctx.read("door_detailer.counterexamples", { elementId }));
    }
  },
});
