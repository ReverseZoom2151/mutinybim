/** Build a small test fixture, then review and stage the same saved selection. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "part", "element_type", "view", "drawing_item", "organization"] },
  parameters: {
    review: { type: "boolean", label: "Use the saved wall rather than building the fixture", default: false },
    stage: { type: "boolean", label: "Stage the reviewed copy for approval", default: false },
  },
  run(ctx, { review, stage }) {
    if (review || stage) {
      const a = ctx.model.levels().find((l) => l.kind === "level" && l.name === "Level 1");
      const b = ctx.model.levels().find((l) => l.kind === "level" && l.name === "Level 2");
      if (!a || !b) throw new Error("Save the example setup before reviewing it.");
      ctx.report("Selected wall copy", building.storeyWallCopy(ctx, { sourceLevelId: a.id, targetLevelId: b.id,
        wall: { sourceId: "storey-copy-demo-wall-1", copyId: "demo-wall-upstairs" },
        openings: [{ sourceId: "demo-door", copyId: "demo-door-upstairs" }], stage }));
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    building.level(ctx, { name: "Level 2", elevation: units.m(3.6) });
    const wall = building.wall(ctx, { level, id: "storey-copy-demo-wall", from: { x: units.m(0), y: units.m(0) },
      to: { x: units.m(6), y: units.m(0) }, thickness: units.mm(200), height: units.m(3) });
    building.door(ctx, { wall, id: "demo-door", along: units.m(2), mark: "D-1", width: units.mm(900), handing: "LHR" });
    building.window(ctx, { wall, id: "demo-window", along: units.m(4), mark: "W-1", width: units.mm(950), sill: units.mm(850) });
    ctx.label("Draw the synthetic two-storey host copy setup");
  },
});
