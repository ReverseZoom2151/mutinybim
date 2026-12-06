/** Approve the synthetic setup, then run with review=true. */
import { building, defineScript, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "space", "element_type", "column", "part", "part_type", "component", "organization"] },
  parameters: { review: { type: "boolean", label: "Review the saved passage", default: false } },
  run(ctx, { review }) {
    if (review) {
      const level = ctx.model.levels().find((l) => l.kind === "level" && l.name === "Level 1");
      if (!level) throw new Error("Save the synthetic setup first.");
      ctx.report("Measured passage", building.passageRouteEvidence(ctx, {
        levelId: level.id, roomIds: ["passage-west", "passage-east"], doorIds: ["passage-door"], start: at(1, 0.7), end: at(5, 0.7),
        via: [{ roomId: "passage-west", points: [at(2, 0.5)] }],
      }));
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const wall = { level, thickness: units.mm(200), height: units.m(2.8) };
    building.walls(ctx, { ...wall, closed: true, points: [at(0, 0), at(6, 0), at(6, 1.4), at(0, 1.4)] });
    const divider = building.wall(ctx, { ...wall, id: "passage-divider", from: at(3, 0), to: at(3, 1.4) });
    building.door(ctx, { wall: divider, id: "passage-door", along: units.m(0.7), width: units.mm(850), mark: "D-01" });
    building.spaceInWalls(ctx, { level, id: "passage-west", name: "West corridor", number: "C-01", inside: at(1, 0.7) });
    building.spaceInWalls(ctx, { level, id: "passage-east", name: "East corridor", number: "C-02", inside: at(5, 0.7) });
    ctx.label("Draw two bounded corridors and their common door");
  },
});
