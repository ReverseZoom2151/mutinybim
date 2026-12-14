/** Synthetic Kitchen 202. Run with npm run example -- eccentric-transition. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const { mm } = units;
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const system = { id: ctx.id("kitchen"), kind: "supply_air", name: "Kitchen 202 sample" } as const;
    const duct = { level, domain: "duct", system } as const;
    const point = (offset: number, along: number) => ({ x: mm(-30000 + offset), y: mm(-30000 + along) });
    const trunk = routes.along(ctx, { ...duct, size: routes.rect(mm(600), mm(200)), height: mm(3000),
      points: [point(0, 0), point(0, 4000)] });
    // Northbound, the left face is west. Shift 100 mm, then another 75 mm.
    const fittings = routes.eccentricTransition("left");
    const middle = routes.along(ctx, { ...duct, fittings, size: routes.rect(mm(400), mm(200)),
      from: routes.atRunEnd(trunk.segment(1), "end"), points: [point(-100, 8000)] });
    const last = routes.along(ctx, { ...duct, fittings, size: routes.rect(mm(250), mm(200)),
      from: routes.atRunEnd(middle.segment(1), "end"), points: [point(-175, 12000)] });
    ctx.report("Kitchen 202", [trunk, middle, last].map(route => {
      const segment = ctx.model.find(route.segment(1));
      if (segment?.kind !== "run_segment") throw new Error("Missing duct");
      const { size, start } = segment;
      if (!size || typeof size !== "object" || !("shape" in size) || size.shape !== "rect" ||
          !("width" in size) || typeof size.width !== "number" ||
          !start || typeof start !== "object" || !("x" in start) || typeof start.x !== "number") {
        throw new Error("Expected a rectangular duct with a start point");
      }
      return { widthMm: size.width, centerMm: start.x, westMm: start.x - size.width / 2 };
    }));
    ctx.note({ publicNote: "Synthetic Kitchen 202 duct reductions with the west face flush." });
  },
});
