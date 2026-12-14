// Synthetic source coordinates in PDF points on a 1:50 plan. Exclude the inset on the right.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Link a synthetic plan for a grid check." });
    const level = building.level(ctx, { name: "Plan", elevation: units.mm(0) });
    const id = documents.linkCad(ctx, { name: "Window.pdf", format: "pdf", paperScale: "1:50", page: 2, host: { kind: "level", level },
      vectors: { layers: [{ name: "Faces" }], segments: [
        { x1: 0, y1: 95, x2: 300, y2: 95 }, { x1: 0, y1: 105, x2: 300, y2: 105 },
        { x1: 400, y1: 95, x2: 500, y2: 95 }, { x1: 400, y1: 105, x2: 500, y2: 105 },
      ] } });
    const mmPerPoint = 50 * 25.4 / 72;
    const plan = documents.readPlan(ctx, id, {
      crop: { minX: 0, minY: 0, maxX: 310, maxY: 200 }, toleranceMm: 1,
      controls: [
        { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
        { sheet: { x: 300, y: 0 }, modelMm: { x: 300 * mmPerPoint, y: 0 } },
        { sheet: { x: 0, y: 200 }, modelMm: { x: 0, y: 200 * mmPerPoint } },
      ],
    });
    ctx.report("Review plan candidates", { id, plan });
  },
});
