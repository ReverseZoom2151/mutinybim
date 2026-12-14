/** Proposed layers only. This read does not change the saved envelope. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true },
  run(ctx) {
    const core = { materialId: "architecture.batt_insulation", thickness: units.mm(90) };
    const rated = building.assemblyThermal([
      { materialId: "architecture.brick_red", thickness: units.mm(100) },
      core,
      { materialId: "architecture.gypsum_partition", thickness: units.mm(15) },
    ], { requireComplete: true });
    const proposal = building.assemblyThermal([
      { materialId: "example.unrated_finish", thickness: units.mm(10) }, core,
    ]);
    ctx.report("Complete proposed layers", rated);
    ctx.report("Alternative finish", proposal.complete ? proposal : { complete: false, warnings: proposal.warnings });
  },
});
