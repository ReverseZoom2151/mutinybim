/** A verified synthetic PDF area and one inner opening, not a way to verify a live file from a script. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const underlayId = ctx.id("reference");
    const expectedDigest = "sha256:" + "2".repeat(64);
    ctx.label("PDF area: 12 m² less an explicit 1 m² opening");
    ctx.edit({
      type: "place_underlay", underlayId, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "reference-deduction", name: "Synthetic floor opening", page: 1, sourceDigest: expectedDigest },
    });
    ctx.edit({
      type: "calibrate_underlay", underlayId, expectedDigest,
      calibration: { method: "two_points", a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, distanceMm: 4000 },
    });
    documents.recordReferenceMeasurement(ctx, {
      underlayId, expectedDigest, expectedMmPerUnit: 100, pageSize: { x: 100, y: 80 },
      label: "Floor minus opening", kind: "area",
      points: [{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 50, y: 40 }, { x: 10, y: 40 }],
      deductionPoints: [{ x: 20, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 30 }, { x: 20, y: 30 }],
    });
  },
});
