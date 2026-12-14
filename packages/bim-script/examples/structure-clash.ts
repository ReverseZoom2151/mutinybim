/** Three structure-first clashes and a coordinated alternative. See Showcase S-301. */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { clear: { type: "boolean", label: "Move the column clear and open the wall", default: false } },
  run(ctx, { clear }) {
    const { mm } = units;
    const point = (x: number, y: number) => ({ x: mm(x - 40000), y: mm(y - 40000) });
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const wall = building.wall(ctx, { level, id: "sample-wall", from: point(0, 0), to: point(4000, 0), thickness: mm(421), height: mm(3000) });
    const beam = building.beam(ctx, { level, id: "sample-beam", from: point(2000, -1000), to: point(2000, 1000), width: mm(200), depth: mm(300), baseOffset: mm(2800) });
    const column = building.column(ctx, { level, id: "sample-column", at: clear ? point(3500, 1000) : point(2000, 0), width: mm(180), depth: mm(180), height: mm(3000) });
    if (clear) building.wallOpening(ctx, { wall, along: mm(2000), sill: mm(2400), width: mm(300), height: mm(450) });
    const result = checks.clashReport(ctx, { types: ["structure"], ids: [wall, beam, column], detail: "full" });
    ctx.report("Structure-first pairs", result.structure);
    ctx.note({ publicNote: "Check a beam and column against a wall and each other in an isolated sample." });
  },
});
