// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
    building.wall(ctx, { id: "studio-fixed", level, from: { x: units.mm(100), y: units.mm(100) },
      to: { x: units.mm(5100), y: units.mm(100) }, thickness: units.mm(160), height: units.mm(2750) });
    ctx.label("Author an untouched native reference wall in the synthetic studio");
  },
});
