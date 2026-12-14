// SPDX-License-Identifier: Apache-2.0
// Review glazing type, temperature rise, vision lite area and lock function on OP-101 using only the project's saved tables.
import { checks, defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["opening", "wall", "element_type", "space", "service_catalog"] },
  parameters: {},
  run(ctx) {
    const findings = checks.clashes(ctx, {
      ruleset: "issue", ids: ["op-door-1", "op-door-2", "op-door-4"], minSeverity: "info", maxFindings: 100,
    }).filter((f) => [
      "openings.glazing_type_mismatch", "openings.glazing_not_checked",
      "openings.temperature_rise_over_limit", "openings.temperature_rise_not_checked",
      "openings.vision_lite_area", "openings.vision_lite_not_checked", "openings.lock_function_question"].includes(f.rule));
    ctx.report("Vision lite, glazing type, temperature rise and lock function", ctx.read("openings.sort_findings", { findings }));
  },
});
