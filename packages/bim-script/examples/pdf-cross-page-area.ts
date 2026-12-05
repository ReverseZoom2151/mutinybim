/** Synthetic two-page takeoff: 12 + 11 gross, 1 + 1.5 deducted, 20.5 m² net. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    // Synthetic example only. Real project observations come from an authorized host read.
    const digest = "sha256:" + "3".repeat(64);
    const box = (x: number, y: number, w: number, h: number) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + h }, { x, y: y + h }];
    const add = (page: number, scale: number, pageSize: { x: number; y: number }, points: ReturnType<typeof box>, deductionPoints: ReturnType<typeof box>) => {
      const underlayId = ctx.id("reference");
      const source = { format: "pdf", provider: "example.synthetic", ref: "floor-set", name: "Synthetic floors", page, sourceDigest: digest } as const;
      ctx.edit({ type: "place_underlay", underlayId, levelId, source, opacityPct: 0 });
      ctx.edit({ type: "calibrate_underlay", underlayId, expectedDigest: digest,
        calibration: { method: "two_points", a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, distanceMm: 40 * scale } });
      const measurementId = documents.recordReferenceMeasurement(ctx, {
        underlayId, label: "Floor section " + page, expectedDigest: digest, expectedMmPerUnit: scale,
        kind: "area", pageSize, points, deductionPoints,
      });
      documents.reviewReferenceMeasurement(ctx, { underlayId, measurementId, review: "accepted", observedDigest: digest, note: "Synthetic outline and opening verified." });
      return { measurementId, observation: { underlayId, digest, pageSize } };
    };
    const first = add(1, 100, { x: 100, y: 80 }, box(10, 10, 40, 30), box(20, 20, 10, 10));
    const second = add(2, 50, { x: 120, y: 90 }, box(10, 5, 55, 80), box(20, 20, 20, 30));
    ctx.label("Two separate PDF pages: 23 m² gross less 2.5 m², 20.5 m² net");
    documents.recordCrossPageReferenceArea(ctx, {
      underlayId: first.observation.underlayId, firstMeasurementId: first.measurementId,
      secondUnderlayId: second.observation.underlayId, secondMeasurementId: second.measurementId,
      label: "Combined floor area", observedPages: [first.observation, second.observation],
    });
  },
});
