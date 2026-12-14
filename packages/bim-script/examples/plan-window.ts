// Synthetic linked CAD vectors stand in for the extracted PDF page. Exclude the inset on the right.
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Link a synthetic plan for a grid check." });
    const level = building.level(ctx, { name: "Plan", elevation: units.mm(0) });
    const id = documents.linkCad(ctx, { name: "Window.dxf", format: "dxf", host: { kind: "level", level },
      vectors: { unit: "mm", layers: [{ name: "Faces" }], segments: [
        { x1: 0, y1: 95, x2: 300, y2: 95 }, { x1: 0, y1: 105, x2: 300, y2: 105 },
        { x1: 400, y1: 95, x2: 500, y2: 95 }, { x1: 400, y1: 105, x2: 500, y2: 105 },
      ] } });
    const plan = documents.readPlan(ctx, id, {
      crop: { minX: 0, minY: 0, maxX: 310, maxY: 200 }, toleranceMm: 1,
      controls: [
        { sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } },
        { sheet: { x: 300, y: 0 }, modelMm: { x: 6000, y: 0 } },
        { sheet: { x: 0, y: 200 }, modelMm: { x: 0, y: 4000 } },
      ],
    });
    ctx.report("Review plan candidates", { id, plan });
  },
});
