/** Save the two ducts and slab first, then run with review=true. */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["slab", "run_segment", "mep_system"] },
  parameters: { review: { type: "boolean", label: "Review the saved slab and ducts", default: false } },
  run(ctx, { review }) {
    if (review) {
      ctx.report("Measured geometry", checks.clearanceEvidence(ctx, { first: "gap-demo-slab", second: "gap-demo-rect-s1" }));
      ctx.report("Box evidence only", checks.clearanceEvidence(ctx, { first: "gap-demo-slab", second: "gap-demo-round-s1" }));
      return;
    }
    const floor = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const upper = building.level(ctx, { name: "Level 2", elevation: units.m(3.6) });
    building.floor(ctx, { level: upper, id: "gap-demo-slab", points: [at(0, 0), at(4, 0), at(4, 4), at(0, 4)], thickness: units.mm(200) });
    const rect = routes.along(ctx, { id: "gap-demo-rect", level: floor, domain: "duct", height: units.m(3.15), size: routes.rect(units.mm(600), units.mm(300)),
      system: { id: "gap-demo-supply", kind: "supply_air", name: "Demo supply" }, points: [at(1, 1), at(3, 1)] });
    const round = routes.along(ctx, { id: "gap-demo-round", level: floor, domain: "duct", height: units.m(3.3), size: routes.round(units.mm(300)),
      system: { id: "gap-demo-return", kind: "return_air", name: "Demo return" }, points: [at(1, 2), at(3, 2)] });
    const insulation = { kind: "wrap" as const, thicknessMm: units.in_(units.mm(40), "mm") };
    ctx.edit({ type: "set_run_insulation", elementId: rect.segment(1), insulation, scope: "piece" });
    ctx.edit({ type: "set_run_insulation", elementId: round.segment(1), insulation, scope: "piece" });
    ctx.label("Draw two synthetic ducts beneath a floor slab");
  },
});
