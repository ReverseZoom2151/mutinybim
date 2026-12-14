// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

/** Reassess the same typed brief in each authorized native option. No edits. */
export default defineScript({
  kind: "layout",
  reads: { ids: ["site", "L1", "slab-l1-main", "sp-102", "sp-104", "sys-dcw"] },
  parameters: {
    phase: { type: "text", label: "Design phase", default: "Concept", maxLength: 80 },
    base_revision: { type: "number", label: "Saved base revision", default: 0 },
    studio_area: { type: "number", label: "Studio minimum in square metres", default: 35 },
    studio_weight: { type: "number", label: "Studio preference points", default: 3 },
    preview_comparison: { type: "boolean", label: "Preview a same-evidence calibration sheet", default: false } },
  run(ctx, values) {
    ctx.label("Review the synthetic office option brief");
    // Revision zero is the synthetic intake baseline. Pin a saved revision for branch reviews.
    const prepared = documents.prepareDesignProgram({
      entry: "revise", unit: "m2", title: "Synthetic office fit-out", sources: ["Showcase G-905"],
      envelopeId: "slab-l1-main", levelIds: ["L1"],
      intent: { phase: values.phase, baseRevision: values.base_revision,
        systems: [{ id: "sys-dcw", source: "Showcase G-905", priority: "required" }],
        relations: [{ rule: "shared_edge", first: "sp-102", second: "sp-104", weight: 2, source: "Showcase G-905" }] },
      program: [
        { id: "sp-102", label: "Retained services room", minimum: 4, source: "Showcase G-905", priority: "required", retainOutline: true },
        { id: "sp-104", label: "Studio", minimum: values.studio_area, source: "Showcase G-905", priority: "preferred", weight: values.studio_weight },
      ],
    });
    const brief = prepared.brief;
    const review = documents.measureDesignOption(ctx, brief);
    ctx.report("Native plan-outline evidence", review);
    ctx.report("Program before changes", prepared);
    ctx.report("Current constraints and preferences", documents.compareDesignOption(brief, review, review));
    if (values.preview_comparison) {
      ctx.note({ publicNote: "Draw identical native evidence twice to verify same-scale option layout. This is a calibration, not an accepted design." });
      documents.drawDesignOptionPair(ctx, { brief, base: review, left: review, right: review,
        titles: ["Calibration A — same evidence", "Calibration B — same evidence"], number: "G-906" });
    }
  },
});
