// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["slab", "space", "room", "wall"] },
  parameters: {},
  run(ctx) {
    ctx.label("Review the floor shape or start a fresh alternative");
    if (ctx.model.ofKind("slab").length) {
      ctx.report("Floor shape only", building.captureFloorShape(ctx, "slab-l1-main", "mm"));
      return;
    }
    // In a separate empty model replace this synthetic seed with the reviewed report value.
    const point = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
    const seed = { unit: "ft" as const, elevation: units.ft(9), offset: units.mm(50),
      outline: [point(0, 0), point(24, 0), point(24, 18), point(0, 18)],
      holes: [[point(2, 2), point(2, 5), point(6, 5), point(6, 2)]] };
    ctx.note({ publicNote: "Start a separate alternative from the selected floor geometry with a new slab thickness." });
    ctx.report("New alternative", building.startFloorAlternative(ctx, seed, units.mm(180)));
  },
});
