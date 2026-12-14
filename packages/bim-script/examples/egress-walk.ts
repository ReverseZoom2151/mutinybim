/** Synthetic Station 0. Run with npm run example -- egress-walk.
 * Clear width is a continuous strip per leg. Staggered obstacles can narrow
 * that strip even when individual cross sections are wider.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const { mm } = units;
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const path = [-30000, -24000].map(x => ({ x: mm(x), y: mm(-30000) }));
    const route = { level, path, corridorWidth: mm(1800) };
    ctx.edit({ type: "add_architecture", levelId: level, openings: [], rooms: [], casework: [],
      walls: [-30950, -29050].map(y => ({
        wallId: ctx.id("corridor"), start: { x: -30000, y }, end: { x: -24000, y }, thicknessMm: 100, heightMm: 2700,
      })),
    });
    ctx.report("Empty corridor", checks.egressWalk(ctx, route));
    ctx.edit({ type: "add_architecture", levelId: level, walls: [], openings: [], rooms: [],
      casework: [{ componentId: ctx.id("cabinet"), typeName: "Station cabinet", position: { x: -27000, y: -29300 }, size: { x: 1000, y: 400 } }],
    });
    ctx.report("With cabinet", checks.egressWalk(ctx, route));
    ctx.note({ publicNote: "Synthetic Station 0 corridor for geometric review only." });
  },
});
