// SPDX-License-Identifier: Apache-2.0
/** Read-only evidence of what the existing EnergyPlus compiler represents. */
import { defineScript, mechanical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { calc: ["mech.building_envelope_summary"] },
  parameters: {},
  run(ctx) {
    const envelope = mechanical.envelopeSchedule(ctx);
    const coverage = envelope.simulationBasis?.hvacCoverage as undefined | {
      scope: unknown;
      emitted: unknown;
      nativeSystems: readonly unknown[];
      nativeAssignments: readonly unknown[];
    };
    ctx.report("EnergyPlus HVAC export coverage", {
      ok: envelope.ok,
      epJsonDigest: envelope.simulationBasis?.epJsonDigest ?? null,
      scope: coverage?.scope ?? null,
      emitted: coverage?.emitted ?? null,
      nativeSystemCount: coverage?.nativeSystems.length ?? null,
      selectedNativeSystems: coverage?.nativeSystems.slice(0, 20) ?? [],
      nativeAssignmentCount: coverage?.nativeAssignments.length ?? null,
      selectedNativeAssignments: coverage?.nativeAssignments.slice(0, 20) ?? [],
    });
  },
});
