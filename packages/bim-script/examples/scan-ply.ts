// SPDX-License-Identifier: Apache-2.0
/** PLY point cloud: fit walls to the Showcase room's binary PLY copy and compare it with the LAS link, as on G-928. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // The host checks each linked file against its digest and sends a bounded sample with the run: the script opens no file.
  reads: { pointClouds: ["showcase-scan-ply", "showcase-scan"] },
  parameters: {},
  run(ctx) {
    const scans = building.scanLinks(ctx);
    const ply = scans.find((s) => s.format === "ply");
    if (!ply) {
      ctx.report("PLY point cloud", "This host links no PLY point cloud named showcase-scan-ply to the model.");
      return;
    }
    // Each file is read the same way: the stated unit and placement, the same voxel sample, the same cut and fit.
    // The cut is 1.2 m above the model's zero, where the room's floor sits.
    ctx.report("Linked scans by format", scans.map((s) => {
      const cut = building.scanSlice(ctx, { link: s.link, at: units.m(1.2), thickness: units.mm(100) });
      const walls = building.fitWalls(ctx, cut, { minLength: units.m(0.6), maxThickness: units.mm(400) });
      return {
        link: s.link, format: `${s.format.toUpperCase()} ${s.version}`, synthetic: s.synthetic, units: s.units,
        points: s.pointCount, sample: s.samplePoints, spacingMm: Math.round(units.in_(s.sampleSpacing, "mm")),
        wallCandidates: walls.length, twoFaceWalls: walls.filter((w) => w.thickness !== null).length,
      };
    }));
  },
});
