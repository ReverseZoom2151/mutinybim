// SPDX-License-Identifier: Apache-2.0
// Join a printed door-width column to the exit-width rule's verdict by mark, on the Openings Showcase, and class each
// disagreement. The printed schedule below is made up. Reads only.
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["opening", "service_catalog", "element_type", "part_type"] },
  parameters: {},
  run(ctx) {
    ctx.report("Printed widths against openings.exit_clear_width", ctx.read("openings.printed_column", {
      rule: "openings.exit_clear_width",
      source: "Synthetic door schedule, sheet A-601, issue 1",
      column: "WIDTH",
      tolerance: "1/8\"",
      rows: [
        { mark: "OP-1", value: "2'-10\"" },
        { mark: "OP-2", value: "2'-11 7/16\"" },
        { mark: "OP-9", value: "3'-0\"" },
      ],
    }));
    // A project rule can supply its own verdicts. The sample brief requests a rolling OP-5.
    const door = ctx.read("openings.closure_label", { elementId: "op-door-5" }) as { operation?: string };
    const modelValue = door.operation ?? "";
    const printedValue = "SINGLE_SWING_LEFT";
    const verdict = (value: string) => !value ? null : value === "ROLLINGUP" ? "passes" : "fails";
    ctx.report("Printed operation against the sample brief", ctx.read("openings.printed_column", {
      rule: "example.rolling_requested",
      source: "Synthetic door schedule, sheet A-601, issue 1",
      column: "OPERATION", tolerance: "exact",
      rows: [{ mark: "OP-5", value: printedValue }],
      supplied: { source: "Synthetic brief, OP-5 rolling operation", verdicts: [
        { elementId: "op-door-5", modelValue, printedValue, modelVerdict: verdict(modelValue), printedVerdict: verdict(printedValue) },
      ] },
    }));
  },
});
