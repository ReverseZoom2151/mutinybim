// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
    const sources = [
      { id: "studio-r01", number: "R01", digest: "5883ea4adabacbd539933e59c3bd5136f871b18e4ac34316a46b8b2392874495" },
      { id: "studio-r02", number: "R02", digest: "753cb663faf8cb4ac989f065a2a2252cd8c5c6f0cebac1a5179bd378c1a8c3ac" },
    ];
    for (const row of sources) {
      ctx.edit({ type: "place_underlay", underlayId: row.id, levelId: level,
        source: { format: "dxf", provider: "mutinybench-synthetic", ref: `sha256:${row.digest}`, name: `Studio review ${row.number}` } });
      ctx.edit({ type: "calibrate_underlay", underlayId: row.id, calibration: { method: "cad_units", unit: "mm" } });
    }
    ctx.edit({ type: "edit_underlay", underlayId: "studio-r01", hidden: true, locked: true });
    ctx.label("Preserve the superseded studio outline and keep the reviewed release visible");
  },
});
