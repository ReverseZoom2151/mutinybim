// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

const m = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true },
  run(ctx) {
    const level = building.level(ctx, { id: "g-floor", name: "Greenhouse podium", elevation: units.m(0.25) });
    building.floor(ctx, { level, id: "greenhouse-pad", points: [m(0, 0), m(18, 0), m(18, 12), m(0, 12)], thickness: units.mm(175) });
    building.wall(ctx, { level, id: "service-partition", from: m(2, 4), to: m(7, 4), thickness: units.mm(125), height: units.m(2.7) });
    building.wall(ctx, { level, id: "fixed-screen", from: m(9, 8), to: m(16, 8), thickness: units.mm(80), height: units.m(3) });
  },
});
