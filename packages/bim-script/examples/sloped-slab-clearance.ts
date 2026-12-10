/**
 * Report one native sloped slab without claiming a measured clash or clearance.
 * Set savedSlabId to review an existing slab without editing it.
 * Run locally with npm run example -- sloped-slab-clearance.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["slab"] },
  parameters: {},
  run(ctx) {
    const savedSlabId = "";
    const id = savedSlabId || "example-sloped-slab-coverage";
    if (!savedSlabId) {
      const level = building.level(ctx, { id: "example-sloped-slab-level", name: "Slope coverage test", elevation: units.mm(3500) });
      const outline = [{ x: 0, y: 0 }, { x: 3000, y: 0 }, { x: 3000, y: 2500 }, { x: 0, y: 2500 }];
      const holes = [[{ x: 1000, y: 1000 }, { x: 1000, y: 1500 }, { x: 1500, y: 1500 }, { x: 1500, y: 1000 }]];
      ctx.edit({ type: "create_element", kind: "slab", elementId: id, levelId: level,
        placement: { kind: "area", outline, holes }, size: { thicknessMm: 150 } });
      ctx.edit({ type: "set_element_placement", elementId: id, placement: {
        kind: "area", levelId: level, outline, holes, offsetMm: 0, vertical: "top", slope: { directionDeg: 31, rise: 0.125 },
      } });
      if (ctx.decisions.storybook({ limit: 1 }).strictProvenance) {
        ctx.note({ publicNote: "Added a synthetic sloped slab to demonstrate why the clearance check cannot infer its height." });
      }
    }
    ctx.report("Slab clash check coverage", checks.clashReport(ctx, { ids: [id], types: ["hard", "soft"], detail: "compact" }));
    ctx.label("Check the sloped slab without assuming its height");
  },
});
