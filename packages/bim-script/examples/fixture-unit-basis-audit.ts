/**
 * Compare independent fixture-unit tables for five marks on the Showcase.
 * The values are invented for this example. They are not code-table rows and
 * the report neither changes project criteria nor sizes a system.
 */
import { defineScript, plumbing } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["part"] },
  parameters: {},
  run(ctx) {
    const result = plumbing.fixtureUnitBases(ctx, {
      unit: "DFU",
      bases: {
        "Synthetic A": { "WC-1": 6, "WC-2": 6, "L-1": 1, "L-2": 1, "KS-1": 2 },
        "Synthetic B": { "WC-1": 8, "WC-2": 6, "L-1": 1, "L-2": 1, "KS-1": 2 },
      },
      printed: { "Synthetic A": 16, "Synthetic B": 17 },
    });
    ctx.report("Fixture-unit basis comparison (synthetic)", result);
  },
});
