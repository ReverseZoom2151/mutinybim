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
    const zoneIds = ["zone-thermal-rtu1", "zone-vent-rtu1"];
    const available = new Set(ctx.model.ofKind("zone").map((zone) => String(zone.id)));
    if (!zoneIds.every((id) => available.has(id))) {
      ctx.report("Zone review needs the existing Showcase zones", { missing: zoneIds.filter((id) => !available.has(id)) });
      return;
    }
    for (const zoneId of zoneIds) {
      ctx.report(zoneId, mechanical.psychrometricZoneReview(ctx, zoneId));
    }
  },
});
