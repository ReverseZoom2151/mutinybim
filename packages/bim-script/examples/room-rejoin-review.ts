/**
 * Run once on a synthetic test model, then approve and apply the setup.
 * Run again with review=true. The second run rehearses a saved room rejoin
 * and reports what would happen without creating a merge or changing a record.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const parentId = "demo-room-rejoin";
const west = "demo-room-west";
const east = "demo-room-east";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "space", "space_separator", "ceiling", "zone", "load_point", "organization"] },
  parameters: { review: { type: "boolean", label: "Review the saved split", default: false } },
  run(ctx, { review }) {
    if (review) {
      ctx.report("Saved room rejoin, not applied", building.previewSpaceRejoin(ctx, { spaceId: parentId }));
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    building.walls(ctx, { level, points: [at(0, 0), at(6, 0), at(6, 4), at(0, 4)], closed: true, thickness: units.mm(200), height: units.m(3) });
    building.spaceInWalls(ctx, { level, inside: at(2.5, 2), number: "R101", name: "Demo office", id: parentId });
    // The native command takes model millimetres. Convert explicitly at the command boundary.
    const linePoint = (x: number, y: number) => ({ x: units.in_(units.m(x), "mm"), y: units.in_(units.m(y), "mm") });
    ctx.edit({ type: "split_space", spaceId: parentId, childIds: [west, east], separatorId: "demo-room-separation",
      line: { start: linePoint(3, -0.2), end: linePoint(3, 4.2) } });
    building.ceiling(ctx, { level, space: west, id: "demo-west-ceiling",
      outline: [at(0.5, 0.5), at(2.5, 0.5), at(2.5, 3.5), at(0.5, 3.5)], height: units.m(2.6) });
    ctx.edit({ type: "create_zone", zoneId: "demo-east-zone", name: "Demo zone", purpose: "thermal", spaceIds: [east] });
    ctx.label("Draw the synthetic room split for the rejoin review");
  },
});
