/** Lower outlet and upper pickup on a vertical storm leader. See RD-1 on Showcase P-102. */
import { building, defineScript, routes, units } from "@permitzip/bim-script";

const point = (x: number) => ({ x: units.ft(x), y: units.ft(-100) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Show how two branch fittings on a capped storm leader handle opposite flow directions." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const pipe = { level, domain: "pipe" as const, size: routes.pipe(units.in(4), "pvc"),
      system: { id: "storm-sample", kind: "storm" as const, name: "Sample storm drainage" } };
    const leader = routes.along(ctx, { ...pipe, id: "sample-leader", height: units.ft(8), capEnd: true,
      points: [{ ...point(40), height: units.ft(8) }, { ...point(40), height: units.ft(1) }] });
    // The lower header falls away from the cap. The upper pickup falls toward the leader.
    routes.branch(ctx, { ...pipe, id: "sample-header", trunk: leader.segment(1), height: units.ft(2),
      points: [point(40), point(0)] });
    routes.branch(ctx, { ...pipe, id: "sample-pickup", trunk: leader.segment(1), height: units.ft(6),
      points: [point(40), point(55)] });
  },
});
