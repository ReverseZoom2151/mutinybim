/** Measure a stretched synthetic PDF independently in X and Y. Nothing reads or verifies live files in this example. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const underlayId = ctx.id("reference");
    const expectedDigest = "sha256:" + "1".repeat(64);
    ctx.label("PDF axis correction: turn a stretched page rectangle back into a measured square");
    ctx.edit({
      type: "place_underlay", underlayId, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "reference-axes", name: "Synthetic stretched scan", page: 1, sourceDigest: expectedDigest },
    });
    const pageSize = { x: 250, y: 150 };
    const a = { x: 20, y: 20 }, b = { x: 120, y: 20 }, c = { x: 120, y: 60 }, d = { x: 20, y: 60 };
    const axesCalibrationId = documents.calibrateReferenceMeasurementAxes(ctx, { underlayId, pageSize, expectedDigest,
      horizontal: { a, b, distanceMm: 4000 }, vertical: { a, b: d, distanceMm: 4000 },
      diagonal: { a, b: c, distanceMm: Math.hypot(4000, 4000), toleranceMm: 1 },
    });
    const evidence = { underlayId, pageSize, expectedDigest, axesCalibrationId };
    documents.recordReferenceMeasurement(ctx, { ...evidence, label: "Corrected square diagonal", kind: "length", points: [a, c] });
    documents.recordReferenceMeasurement(ctx, { ...evidence, label: "Corrected 4 m by 4 m square", kind: "area", points: [a, b, c, d] });
  },
});
