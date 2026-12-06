/**
 * Draw two open rooms, showing one clear extension and a choice at one isolated join.
 * The script leaves the gap untouched so the person can review it on the plan.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review a short wall gap without applying");
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const wall = (id: string, from: ReturnType<typeof at>, to: ReturnType<typeof at>) =>
      building.wall(ctx, { id, level, from, to, thickness: units.mm(150), height: units.mm(3000) });
    wall("gap-south", at(0, 0), at(6000, 0));
    wall("gap-east", at(6000, 0), at(6000, 3750));
    wall("gap-north", at(6000, 4000), at(0, 4000));
    wall("gap-west", at(0, 4000), at(0, 0));
    const preview = building.wallGapRepairPreview(ctx, { level, inside: at(3500, 2100) });
    if (!preview.ok) throw new Error(preview.message);
    ctx.report("Verified extension, not applied", preview);

    wall("choice-south", at(9000, 0), at(15_000, 0));
    wall("choice-east", at(15_000, 0), at(15_000, 4000));
    const directionWall = wall("choice-north-east", at(12_125, 4000), at(15_000, 4000));
    wall("choice-north-west", at(9000, 4000), at(11_875, 4000));
    wall("choice-west", at(9000, 4000), at(9000, 0));
    const inside = at(12_500, 2100);
    const alternatives = building.wallGapRepairPreview(ctx, { level, inside });
    if (alternatives.ok || !alternatives.choices) throw new Error("Expected two verified directions.");
    ctx.report("Two alternate directions, neither applied", alternatives.choices);
    // This synthetic example explicitly asks about the east segment. For a live
    // drawing use the direction the person chose after reviewing the alternatives.
    const direction = alternatives.choices.find((candidate) => candidate.from.wallId === directionWall)?.direction;
    if (!direction) throw new Error("The requested segment was not an option.");
    const chosen = building.wallGapRepairPreview(ctx, { level, inside, direction });
    if (!chosen.ok) throw new Error(chosen.message);
    ctx.report("Checked the chosen wall and room area, not applied", chosen);
  },
});
