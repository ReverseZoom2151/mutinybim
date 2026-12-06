// SPDX-License-Identifier: Apache-2.0
/** A deliberately fictional room with a vertical mock opening and a different-operation control. */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const walls = building.walls(ctx, { level, points: [point(0, 0), point(8000, 0), point(8000, 6000), point(0, 6000)],
      closed: true, height: units.mm(3800), thickness: units.mm(150) });
    building.door(ctx, { id: "synthetic-motion-door", wall: walls.element(1), along: units.mm(3000),
      width: units.mm(3000), height: units.mm(2400), mark: "MOCK-ROLLER", operation: "ROLLINGUP", external: true });
    building.door(ctx, { id: "synthetic-fixed-control", wall: walls.element(3), along: units.mm(3000),
      width: units.mm(1200), height: units.mm(2100), mark: "MOCK-SLIDER", operation: "SLIDING_TO_LEFT", external: true });
    building.spaceInWalls(ctx, { id: "synthetic-motion-space", level, inside: point(4000, 3000), number: "01", name: "Synthetic motion room" });
    documents.planView(ctx, { level, name: "Synthetic offline motion plan", scale: 48 });
    ctx.note({ publicNote: "Create a fictional opening and reference plan for an offline geometric timing exercise only." });
  },
});
