/** A synthetic 16 m² net area across two regions on a single calibrated PDF page. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const underlayId = ctx.id("reference");
    const expectedDigest = "sha256:" + "3".repeat(64);
    const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    ctx.label("PDF area: 18 m² gross, 2 m² deducted, 16 m² net");
    ctx.edit({
      type: "place_underlay", underlayId, levelId, opacityPct: 0,
      source: { format: "pdf", provider: "example.synthetic", ref: "reference-compound", name: "Synthetic separated floors", page: 1, sourceDigest: expectedDigest },
    });
    ctx.edit({
      type: "calibrate_underlay", underlayId, expectedDigest,
      calibration: { method: "two_points", a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, distanceMm: 4000 },
    });
    documents.recordReferenceMeasurement(ctx, {
      underlayId, expectedDigest, expectedMmPerUnit: 100, pageSize: { x: 100, y: 80 },
      label: "Net floor area", kind: "area", points: box(10, 10, 40, 30),
      compoundArea: {
        primaryDeductions: [box(20, 20, 10, 10), box(35, 20, 5, 10)],
        additionalRegions: [{ points: box(65, 10, 30, 20), deductions: [box(70, 15, 10, 5)] }],
      },
    });
  },
});
