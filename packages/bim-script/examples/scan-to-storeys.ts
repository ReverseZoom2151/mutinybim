/** Scan to storeys: find the horizontal surfaces of a linked point cloud, pair them into slabs, and propose each storey's level and wall height. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // The host checks the linked file against its digest and sends a bounded sample with the run: the script opens no file.
  reads: { levels: true, pointClouds: ["showcase-scan-storeys"] },
  parameters: {
    // The scan sees only the top of the bottom slab and the underside of the top one: their thicknesses are the person's.
    bottom_slab_mm: { type: "number", label: "Bottom slab thickness (mm)", default: 300, min: 50, max: 1500 },
    top_slab_mm: { type: "number", label: "Top slab thickness (mm)", default: 400, min: 50, max: 1500 },
    place: { type: "boolean", label: "Place a level at each proposed storey", default: false },
  },
  run(ctx, { bottom_slab_mm, top_slab_mm, place }) {
    const [scan] = building.scanLinks(ctx);
    if (!scan) {
      ctx.report("Scan to storeys", "This host links no point cloud named showcase-scan-storeys to the model.");
      return;
    }
    const fit = building.fitStoreys(ctx, {
      link: scan.link, bottomSlabThickness: units.mm(bottom_slab_mm), topSlabThickness: units.mm(top_slab_mm),
    });
    ctx.report("Horizontal surfaces", fit.surfaces.map((s, i) => ({ no: i + 1, elevationMm: s.elevationMm, binsMm: `${s.fromMm} to ${s.toMm}`, points: s.pointCount })));
    if (fit.status === "refused") {
      // A named reason, never a guess: too_few_points, no_horizontal_surface, single_plane or slab_too_thick.
      ctx.report("Refused", { reason: fit.reason, detail: fit.detail });
      return;
    }
    ctx.report("Slabs", fit.slabs.map((s, i) => ({ no: i + 1, bottomMm: s.bottomMm, topMm: s.topMm, thicknessMm: s.thicknessMm, from: s.thicknessFrom, areaM2: Math.round(s.areaMm2 / 1e4) / 100 })));
    ctx.report("Storeys", fit.storeys.map((t, i) => ({ no: i + 1, levelMm: t.elevationMm, rangeMm: `${t.fromMm} to ${t.toMm}`, points: t.pointCount, wallBaseMm: t.wallBaseMm, wallHeightMm: t.wallHeightMm })));
    if (!place) return;
    ctx.note({ publicNote: "Levels proposed from the linked scan's floor slabs." });
    const levels = fit.storeys.map((t, i) => building.level(ctx, { name: `Scan storey ${i + 1}`, elevation: t.elevation }));
    ctx.label(`Place ${levels.length} levels from the linked scan's slabs`);
  },
});
