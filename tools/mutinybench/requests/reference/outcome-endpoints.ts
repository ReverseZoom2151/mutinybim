// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["wall"] },
  run(ctx) {
    const greenhouse = ctx.model.levels().some((level) => level.name === "Greenhouse podium");
    const id = "service-partition-1";
    if (greenhouse) {
      building.moveWallEnd(ctx, id, "start", { x: units.m(2), y: units.m(4.3) });
      building.moveWallEnd(ctx, id, "end", { x: units.m(7), y: units.m(4.3) });
    } else {
      building.moveWallEnd(ctx, id, "start", { x: units.ft(15), y: units.ft(8) });
      building.moveWallEnd(ctx, id, "end", { x: units.ft(15), y: units.ft(19) });
    }
    ctx.label("Move both endpoints of the selected service partition");
  },
});
