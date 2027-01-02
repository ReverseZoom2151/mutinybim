// SPDX-License-Identifier: Apache-2.0
// Showcase G-930. Four columns and a pump all move 1 m east and 2 m north
// between files. Only the pump also rises 100 mm. Match by persistent IFC ID
// before using measurements from your files. Coordinates are millimetres.
import { defineScript, ifc } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const pair = (id: string, x: number, y: number, rise = 0) => ({
      id,
      original: { originMm: { x, y, z: 0 } },
      exported: { originMm: { x: x + 1000, y: y + 2000, z: rise } },
    });
    const result = ifc.positionDrift({
      toleranceMm: 5,
      pairs: [pair("A", 0, 0), pair("B", 6000, 0), pair("C", 0, 8000), pair("D", 6000, 8000), pair("Pump", 3000, 4000, 100)],
    });
    ctx.report("IFC position drift (mm)", result);
  },
});
