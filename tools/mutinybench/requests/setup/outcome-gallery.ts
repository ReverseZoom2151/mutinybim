// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const ft = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true },
  run(ctx) {
    const level = building.level(ctx, { id: "mezz", name: "Mechanical mezzanine", elevation: units.ft(14) });
    building.wall(ctx, { level, id: "service-partition", from: ft(14, 8), to: ft(14, 19), thickness: units.in(6), height: units.ft(10) });
    building.wall(ctx, { level, id: "fixed-screen", from: ft(8, 24), to: ft(36, 24), thickness: units.in(8), height: units.ft(11) });
    routes.along(ctx, { id: "gallery-air", level, domain: "duct", size: routes.rect(units.in(12), units.in(8)), height: units.ft(9),
      system: { id: "gallery-sa", name: "Gallery supply", kind: "supply_air" }, points: [ft(20, 2), ft(30, 2)] });
  },
});
