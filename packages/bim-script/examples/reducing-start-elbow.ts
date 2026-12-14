// SPDX-License-Identifier: Apache-2.0
// An isolated exercise. Without a matching bend, allow space for a separate reducer.
import { building, defineScript, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const system = { id: ctx.id("demo-loop"), kind: "hydronic_supply" as const, name: "Reducing elbow exercise" };
    const base = { level, domain: "pipe" as const, system };
    const from = routes.pipe(units.in(1), "copper");
    const to = routes.pipe(units.in(2), "copper");
    const bends = routes.reducingElbows(ctx, system.kind, from, to, 90);
    const pt = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const leg = routes.along(ctx, { ...base, id: "demo-heat-leg", size: from, height: units.mm(2700), points: [pt(200000, 206000), pt(203000, 206000)] });
    const start = routes.atRunEnd(leg.segment(1), "end");
    if (bends.length) {
      routes.along(ctx, { ...base, id: "demo-heat-main", size: to, from: start, turnAtStart: true, points: [pt(203000, 209000)] });
      ctx.label("Turn at the open end with a listed reducing elbow");
    } else {
      routes.along(ctx, { ...base, id: "demo-heat-main", size: to, from: start, points: [pt(204500, 206000), pt(204500, 209000)] });
      ctx.label("No matching reducing elbow. Allow a straight piece and separate reducer.");
    }
    ctx.note({ publicNote: "Exercise the active fitting library on a synthetic heating loop." });
  },
});
