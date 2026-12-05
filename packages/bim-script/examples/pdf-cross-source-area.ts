/** Three synthetic PDF pages on one level, with two checked model controls. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const pageSize = { x: 100, y: 80 };
const p = (x: number, y: number) => ({ x, y });
const box = (x: number, y: number, w: number, h: number) => [p(x, y), p(x + w, y), p(x + w, y + h), p(x, y + h)];

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const levelId = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const modelAnchors: [ReturnType<typeof p>, ReturnType<typeof p>] = [p(2_500, 1_000), p(3_000, 1_500)];
    // These are synthetic inputs. Real observations come from independently reading authorized PDF bytes and page sizes.
    const components = [
      { key: "3", name: "Floor", at: p(0, 0), scale: 100, outline: box(0, 0, 30, 20), hole: box(10, 5, 10, 10) },
      { key: "4", name: "Annex", at: p(2_000, 0), scale: 50, outline: box(0, 0, 40, 40) },
      { key: "5", name: "Detail", at: p(1_500, 500), scale: 200, outline: box(0, 0, 5, 5) },
    ].map(({ key, name, at, scale, outline, hole }) => {
      const underlayId = ctx.id("reference");
      const digest = "sha256:" + key.repeat(64);
      ctx.edit({ type: "place_underlay", underlayId, levelId, opacityPct: 0,
        source: { format: "pdf", provider: "example.synthetic", ref: key, name, page: 1, sourceDigest: digest } });
      ctx.edit({ type: "calibrate_underlay", underlayId, expectedDigest: digest, modelAt: at,
        calibration: { method: "two_points", a: p(0, 0), b: p(20, 0), distanceMm: 20 * scale } });
      const measurementId = documents.recordReferenceMeasurement(ctx, {
        underlayId, label: name, expectedDigest: digest, expectedMmPerUnit: scale,
        kind: "area", pageSize, points: outline, ...(hole ? { deductionPoints: hole } : {}),
      });
      documents.reviewReferenceMeasurement(ctx, { underlayId, measurementId, review: "accepted", observedDigest: digest, note: "Synthetic original measured." });
      const [a, b] = modelAnchors;
      const toPage = ({ x, y }: ReturnType<typeof p>) => p((x - at.x) / scale, (y - at.y) / scale);
      return { component: { underlayId, measurementId }, observation: { underlayId, digest, pageSize },
        controls: { underlayId, points: [toPage(a), toPage(b)] as [ReturnType<typeof p>, ReturnType<typeof p>] } };
    });
    ctx.label("Three aligned PDF outlines: 7.5 m² after removing 2.5 m² of overlap");
    ctx.note({ publicNote: "Synthetic quantity example. These outlines are independent reference evidence, not native model quantities." });
    documents.recordCrossSourceReferenceArea(ctx, {
      label: "Registered synthetic extent", mode: "aligned_union", components: components.map((row) => row.component),
      observedPages: components.map((row) => row.observation),
      registration: { toleranceMm: 0.05, modelAnchors, pages: components.map((row) => row.controls) },
    });
  },
});
