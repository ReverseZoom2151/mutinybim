// SPDX-License-Identifier: Apache-2.0
/** Read-only review of two existing synthetic zones assigned to the same rooftop unit. */
import { defineScript, mechanical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["space", "zone", "wall", "opening", "slab", "architecture.roof", "part", "part_type", "load_point"],
  },
  parameters: {},
  run(ctx) {
    for (const zoneId of ["zone-thermal-rtu1", "zone-vent-rtu1"]) {
      ctx.report(zoneId, mechanical.psychrometricZoneReview(ctx, zoneId));
    }
  },
});
