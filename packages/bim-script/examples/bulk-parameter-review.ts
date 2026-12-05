/** Review a single field for a mixed Showcase selection. No model edit is applied. */
import { building, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["site", "element_type", "slab", "wall", "organization", "grid", "column", "component", "beam",
    "opening", "ceiling", "architecture.stair", "architecture.roof", "architecture.railing", "space", "part_type", "part", "mep_system",
    "run_segment", "run_fitting", "service_catalog", "determination", "service_link", "view_template", "view", "drawing_item", "sheet",
    "viewport", "zone", "load_point", "civil.grading_surface", "civil.feature_line", "construction_stage"] },
  parameters: {},
  run(ctx) {
    ctx.report("One instance field, not applied", building.bulkParameterReview(ctx, {
      ids: ["w-l1-print-w", "w-l1-print-s", "L1"], parameter: "architecture.is_external", value: true,
    }));
  },
});
