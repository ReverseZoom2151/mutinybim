// SPDX-License-Identifier: Apache-2.0
/** Read-only EnergyPlus compiler notes for the existing synthetic Showcase. */
import { defineScript, mechanical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {
    levels: true,
    kinds: ["space", "zone", "wall", "opening", "slab", "architecture.roof", "load_point"],
    calc: ["mech.building_envelope_summary"],
  },
  parameters: {},
  run(ctx) {
    const envelope = mechanical.envelopeSchedule(ctx);
    ctx.report("EnergyPlus envelope input review", {
      ok: envelope.ok,
      epJsonDigest: envelope.simulationBasis?.epJsonDigest ?? null,
      compilerWarnings: envelope.compilerWarnings,
    });
  },
});
