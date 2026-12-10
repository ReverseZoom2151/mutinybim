/**
 * Review two connected pipe legs while holding the first invert fixed.
 *
 * The example builds a small synthetic chain on its own level. It reports the
 * default trial and stages the native grade steps for the same approval as the
 * new geometry. Set seed to false to review that existing exact-ID chain again,
 * or stage to false to read it without editing. This is not a sizing or code
 * check. Run with npm run example -- pipe-grade-chain.
 */
import { building, defineScript, plumbing, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {
    seed: { type: "boolean", label: "Create a separate synthetic test chain", default: true },
    stage: { type: "boolean", label: "Stage the grade steps for approval", default: true },
  },
  run(ctx, { seed, stage }) {
    const prefix = "example-grade-chain";
    if (seed) {
      const level = building.level(ctx, { id: `${prefix}-level`, name: "Pipe Grade Example", elevation: units.m(20) });
      const leg = routes.along(ctx, { id: prefix, level, domain: "pipe", size: routes.pipe(units.in(1), "copper"),
        system: { id: `${prefix}-water`, kind: "domestic_cold_water", name: "Synthetic grade example" }, height: units.ft(5),
        points: [{ x: units.ft(1000), y: units.ft(1000) }, { x: units.ft(1010), y: units.ft(1000) }] });
      ctx.edit({ type: "split_run", idPrefix: `${prefix}-split`, segmentId: leg.segment(1), atMm: 1524 });
    }
    const result = plumbing.previewPipeGradeChain(ctx, { segmentIds: [`${prefix}-s1`, `${prefix}-split-s1`],
      fixedEnd: "start", fall: "away_from_fixed", slope: units.of("slope", 0.25, "in/ft"), stage });
    if (result.status !== "staged" && result.status !== "previewed") throw new Error(result.reason);
    if (seed || result.status === "staged") ctx.note({ publicNote: "Demonstrate the fixed upstream invert and checked native grade steps on a separate synthetic pipe chain." });
    ctx.label("Review the synthetic pipe grade chain with the upstream invert held");
    ctx.report("Checked grade chain", result);
  },
});
