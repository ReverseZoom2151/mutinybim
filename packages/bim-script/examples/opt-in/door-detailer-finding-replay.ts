// SPDX-License-Identifier: Apache-2.0
// From DD-305 in the Showcase with Openings and Door detailer pinned.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "element_type", "service_catalog"] },
  parameters: {},
  run(ctx) {
    for (const elementId of ["dd-door-3", "dd-door-1"]) {
      ctx.report(elementId, ctx.read("door_detailer.finding_replay", { elementId }));
    }
  },
});
