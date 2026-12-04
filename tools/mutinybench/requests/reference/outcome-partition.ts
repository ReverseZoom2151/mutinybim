// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["wall"] },
  run(ctx) {
    const greenhouse = ctx.model.levels().some((level) => level.name === "Greenhouse podium");
    building.moveWall(ctx, "service-partition-1", greenhouse
      ? { x: units.mm(0), y: units.mm(300) }
      : { x: units.in(12), y: units.in(0) });
    ctx.label("Move only the selected service partition");
  },
});
