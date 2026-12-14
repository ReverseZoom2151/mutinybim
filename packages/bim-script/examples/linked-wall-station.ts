/** A-103 reference case. Read-only, including on an unlinked model. */
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { linked: true },
  parameters: {},
  run(ctx) {
    // All coordinates in mm. Probe both sides and the boundary of an 8-inch wall.
    for (const y of [300, 203.2, 170, -80, 800]) {
      const hit = ctx.model.snapToLinkedWall({ x: 1828.8, y }, { elevationMm: 1200, maxDistanceMm: 450 });
      ctx.report("Y " + y, hit ? {
        model: hit.wall.linkedModelId, id: hit.wall.globalId,
        position: hit.pointOnFace, rotationDeg: hit.rotationDeg,
      } : { status: "no_linked_wall_in_range" });
    }
  },
});
