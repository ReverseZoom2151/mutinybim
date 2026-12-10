/** Compare shared walls and direct modeled connections for a small room program.
 * Run with npm run example -- space-adjacency, or choose Showcase to check the
 * saved Level 1 rooms in A-101 without making any edits.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["space", "wall", "opening", "space_separator", "ceiling", "slab", "roof", "sheet", "view"] },
  parameters: { showcase: { type: "boolean", label: "Review existing Showcase A-101 rooms", default: false } },
  run(ctx, { showcase }) {
    if (showcase) {
      ctx.report("Sheet", ctx.model.ofKind("sheet").find((sheet) => sheet.number === "A-101")?.number ?? "No A-101 on this model");
      ctx.report("Space adjacency", building.spaceAdjacency(ctx, [
        { a: "sp-101", b: "sp-103", relation: "required" },
        { a: "sp-101", b: "sp-102", relation: "required" },
        { a: "sp-101", b: "sp-105", relation: "prohibited" },
      ]));
      return;
    }
    const level = building.level(ctx, { name: "Adjacency work sample", elevation: units.m(0) });
    const p = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    building.walls(ctx, { level, height: units.mm(3000), thickness: units.mm(200), closed: true, points: [p(0, 0), p(9000, 0), p(9000, 4000), p(0, 4000)] });
    const ab = building.walls(ctx, { level, height: units.mm(3000), thickness: units.mm(100), points: [p(3000, 0), p(3000, 4000)] });
    building.walls(ctx, { level, height: units.mm(3000), thickness: units.mm(100), points: [p(6000, 0), p(6000, 4000)] });
    const a = building.spaceInWalls(ctx, { level, inside: p(1500, 2000), number: "1", name: "Reception" });
    const b = building.spaceInWalls(ctx, { level, inside: p(4500, 2000), number: "2", name: "Office" });
    const c = building.spaceInWalls(ctx, { level, inside: p(7500, 2000), number: "3", name: "Store" });
    building.door(ctx, { wall: ab.element(1), along: units.mm(2000), width: units.mm(900), height: units.mm(2100) });
    const plan = documents.planView(ctx, { name: "Adjacency plan", level, scale: 50 });
    const sheet = documents.sheet(ctx, { number: "A-905", name: "Space Adjacency Work Sample" });
    documents.place(ctx, sheet, plan, { x: units.mm(225), y: units.mm(150) });
    ctx.label("Build and review three synthetic rooms on A-905");
    ctx.report("Space adjacency", building.spaceAdjacency(ctx, [
      { a, b, relation: "required" }, { a: b, b: c, relation: "required" }, { a, b: c, relation: "prohibited" },
    ]));
  },
});
