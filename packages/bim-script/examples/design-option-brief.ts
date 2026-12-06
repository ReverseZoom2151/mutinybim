// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, units } from "@permitzip/bim-script";

/** Reassess the same typed brief in each authorized native option. No edits. */
export default defineScript({
  kind: "layout",
  reads: { ids: ["site", "slab-l1-main", "sp-102", "sp-104"] },
  parameters: {},
  run(ctx) {
    ctx.label("Review the synthetic office option brief");
    const review = documents.measureDesignOption(ctx, {
      title: "Synthetic office fit-out",
      sources: ["Showcase G-905"],
      envelopeId: "slab-l1-main",
      program: [
        { id: "sp-102", label: "Retained services room", minimumArea: units.of("area", 4, "m2"), priority: "required", retainOutline: true },
        { id: "sp-104", label: "Studio", minimumArea: units.of("area", 35, "m2"), priority: "preferred" },
      ],
    });
    ctx.report("Native plan-outline evidence", review);
  },
});
