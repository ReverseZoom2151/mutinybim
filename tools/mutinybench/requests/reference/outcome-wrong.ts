// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["wall"] },
  run(ctx) {
    const greenhouse = ctx.model.levels().some((level) => level.name === "Greenhouse podium");
    if (greenhouse) building.moveWall(ctx, "fixed-screen-1", { x: units.mm(0), y: units.mm(300) });
    else building.moveWall(ctx, "service-partition-1", { x: units.mm(12), y: units.mm(0) });
    ctx.label("Synthetic wrong target or wrong unit control");
  },
});
