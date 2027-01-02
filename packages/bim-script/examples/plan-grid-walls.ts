/** Plan grid to walls: trace walls, windows and doors from a colour-coded plan grid, check the L, T and X junctions, and place what was traced. */
import { building, defineScript, units } from "@permitzip/bim-script";

// A made-up 6 m by 4 m plan, one character per 200 mm cell, top row first: S shear wall, I infill wall, W window,
// D door, . empty. It is the class set generative layout work exchanges plans in (arXiv:2311.04052), typed in by hand.
const PLAN = [
  "SIIIWWWWWIIIIISIIIIIWWWWWIIIIS",
  "S.............S..............S",
  "S.............S..............S",
  "S.............D..............S",
  "S.............D..............S",
  "S.............D..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "IIIIIIIIIIIIIIIIIIIIDDDIIIIIII",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "SIIIIIIIIIIIIISIIIIIDDDIIIIIIS",
];

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: { place: { type: "boolean", label: "Place the traced walls, windows and doors", default: true } },
  run(ctx, { place }) {
    // The grid's bottom-left corner goes at (200 m, 200 m), away from the rest of the model.
    const traced = building.tracePlanGrid(ctx, { rows: PLAN, cell: units.mm(200), origin: { x: units.m(200), y: units.m(200) } });
    ctx.report("Traced walls", traced.walls.map((w) => ({
      id: w.id, class: w.wallClass, axis: w.axis, lengthMm: w.lengthMm, thicknessMm: w.thicknessMm, ends: w.ends.join(" / "),
      openings: w.openings.map((o) => `${o.kind} ${o.widthMm} mm at ${o.alongMm} mm`).join(", ") || "none",
    })));
    ctx.report("Junctions", traced.junctions.map((j) => ({ kind: j.kind, xMm: units.in_(j.at.x, "mm"), yMm: units.in_(j.at.y, "mm"), walls: j.walls.join(", ") })));
    ctx.report("Left out", { ignoredCells: traced.ignoredCells, droppedWalls: traced.droppedWalls, regions: traced.unresolved.length });
    if (traced.unresolved.length) ctx.report("Unresolved cells", traced.unresolved.map((r) => ({ ...r })));
    if (!place) return;
    ctx.note({ publicNote: "Walls, windows and doors traced from a colour-coded plan grid. The shear or infill class is only in each wall's label." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    for (const w of traced.walls) {
      const wall = building.wall(ctx, {
        id: `plan-grid-${w.id}`, level, from: w.from, to: w.to, thickness: w.thickness, height: units.m(3),
        label: w.wallClass === "shear" ? "Shear wall, traced from the plan grid" : "Infill wall, traced from the plan grid",
      });
      for (const o of w.openings) {
        if (o.kind === "door") building.door(ctx, { wall, along: o.along, width: o.width });
        else building.window(ctx, { wall, along: o.along, width: o.width });
      }
    }
    const openings = traced.walls.reduce((n, w) => n + w.openings.length, 0);
    ctx.label(`Place ${traced.walls.length} walls and ${openings} openings traced from a plan grid, with ${traced.junctions.length} junctions`);
  },
});
