/** Scan slab outline: fit the floor of a linked point cloud with its convex hull and with a raster outline that keeps inside corners, then place the raster one. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // The host checks the linked file against its digest and sends a bounded sample with the run: the script opens no file.
  reads: { levels: true, pointClouds: ["showcase-scan"] },
  parameters: { place: { type: "boolean", label: "Place the floor from the raster outline", default: true } },
  run(ctx, { place }) {
    const [scan] = building.scanLinks(ctx);
    if (!scan) {
      ctx.report("Scan slab outline", "This host links no point cloud named showcase-scan to the model.");
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const near = { link: scan.link, level, minElevation: units.mm(-200), maxElevation: units.mm(200) };
    // The convex hull bridges an L or a U; the raster outline follows the region the points cover.
    const [convex] = building.fitHorizontalPlanes(ctx, near);
    const [raster] = building.fitHorizontalPlanes(ctx, { ...near, outline: "raster", outlineCell: units.mm(100), outlineClosing: units.mm(500) });
    if (!convex || !raster) {
      ctx.report("Scan slab outline", "The scan has no floor plane near Level 1.");
      return;
    }
    ctx.report("Floor outline, convex hull and raster", [convex, raster].map((p, i) => ({
      outline: i === 0 ? "convex" : "raster", corners: p.outlineMm.length, areaM2: Math.round(p.areaMm2 / 1e4) / 100, elevationMm: p.elevationMm, confidence: p.confidence,
    })));
    if (!place) return;
    ctx.note({ publicNote: "A floor traced from the linked scan's raster outline." });
    building.floor(ctx, { id: "scan-floor-outline", level, points: raster.outline, thickness: units.mm(200) });
    ctx.label(`Place a ${Math.round(raster.areaMm2 / 1e4) / 100} m² floor traced from the linked scan's raster outline (${raster.outlineMm.length} corners)`);
  },
});
