/**
 * Quantity handoff: a wall, the takeoff schedule and separate drawing
 * measurements on a mixed-scale PDF. The drawing id and digest belong to a synthetic
 * example, not a way for a script to read or verify a host's PDF.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const underlayId = ctx.id("reference");
    const sourceDigest = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    ctx.label("Quantity handoff: measure a synthetic PDF separately from the wall takeoff");
    ctx.note({ publicNote: "Worked example for verifying and reviewing quantities taken from a reference page." });
    building.walls(ctx, { level: levelId, points: [{ x: units.mm(0), y: units.mm(0) }, { x: units.mm(5000), y: units.mm(0) }], thickness: units.mm(200), height: units.mm(3000) });
    ctx.edit({
      type: "place_underlay", underlayId, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "reference-quantity", name: "Synthetic quantity plan", page: 1, sourceDigest },
    });
    ctx.edit({
      type: "calibrate_underlay", underlayId, expectedDigest: sourceDigest,
      calibration: { method: "two_points", a: { x: 20, y: 20 }, b: { x: 120, y: 20 }, distanceMm: 5000 },
    });
    const planRegion = ctx.id("plan");
    const detailRegion = ctx.id("detail");
    const evidence = { underlayId, expectedDigest: sourceDigest, pageSize: { x: 250, y: 150 } };
    documents.editReferenceMeasurementRegions(ctx, {
      ...evidence, edit: {
        action: "add", regionId: planRegion, label: "Floor plan", bounds: { min: { x: 10, y: 10 }, max: { x: 130, y: 90 } },
        basis: { method: "two_points", a: { x: 20, y: 20 }, b: { x: 120, y: 20 }, distanceMm: 5000 },
      },
    });
    documents.editReferenceMeasurementRegions(ctx, {
      ...evidence, edit: {
        action: "add", regionId: detailRegion, label: "Enlarged detail", bounds: { min: { x: 145, y: 20 }, max: { x: 240, y: 95 } },
        basis: { method: "two_points", a: { x: 160, y: 40 }, b: { x: 220, y: 40 }, distanceMm: 600 },
      },
    });
    const length = documents.recordReferenceMeasurement(ctx, {
      ...evidence, regionId: planRegion, kind: "length", label: "Reference wall length", points: [{ x: 20, y: 20 }, { x: 120, y: 20 }],
    });
    documents.recordReferenceMeasurement(ctx, {
      ...evidence, regionId: planRegion, kind: "count", label: "Reference fixture count", points: [{ x: 40, y: 40 }, { x: 60, y: 40 }],
    });
    documents.recordReferenceMeasurement(ctx, {
      ...evidence, regionId: planRegion, kind: "area", label: "Reference floor area", points: [{ x: 20, y: 20 }, { x: 120, y: 20 }, { x: 120, y: 80 }, { x: 20, y: 80 }],
    });
    documents.recordReferenceMeasurement(ctx, {
      ...evidence, regionId: detailRegion, kind: "length", label: "Reference detail length", points: [{ x: 160, y: 40 }, { x: 220, y: 40 }],
    });
    documents.reviewReferenceMeasurement(ctx, { underlayId, measurementId: length, review: "accepted", observedDigest: sourceDigest, note: "The synthetic fixture's page and scale are known." });
    documents.takeoffSchedule(ctx, { name: "Quantity handoff example" });
  },
});
