// SPDX-License-Identifier: Apache-2.0
// A reporting example, not acceptance of an undersloped pipe.
import { civil, defineScript, units } from "@permitzip/bim-script";

type Finding = { rule: string; severity: string; message: string };
type StormRead = { invert_precision_mm?: number; findings: readonly Finding[] };

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "zone", "mep_system"] },
  parameters: {},
  run(ctx) {
    const normal = civil.stormNetwork(ctx) as StormRead;
    const review = civil.stormNetwork(ctx, { invertPrecision: units.mm(1) }) as StormRead;
    const slopes = (result: StormRead) => result.findings.filter((f) => f.rule === "civil.slope_below_minimum").slice(0, 10);
    ctx.report("Ordinary storm slope warnings", slopes(normal));
    ctx.report("Explicit measured precision review", { invertPrecisionMm: review.invert_precision_mm, findings: slopes(review) });
  },
});
