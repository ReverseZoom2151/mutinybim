// SPDX-License-Identifier: Apache-2.0
import {
  acceptedCoordinationOpenings, buildSourceReconciliation, copyCoordinationSourceRef, draftPenetrationRequest, previewCoordinationRegisterImpact, reviewAlignedDrawingRevisions, reviewDrawingCoordinates,
  type AlignedDrawingReviewInput, type ClarificationDecision, type ClarificationRound, type CoordinationInput, type CoordinationRegisterItem,
  type CoordinationSource, type CoordinationSourceRef, type DrawingCoordinateSetup, type DrawingImpactTarget, type DrawingIntakeReceipt, type PenetrationRequestSpec,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

export const coordination = {
  /** Draft an opening with native pins and requester evidence. The script does not add it to the register or approve it. */
  penetrationRequest(ctx: ScriptContext, input: PenetrationRequestSpec) {
    ctx.model.get(input.levelId);
    ctx.model.get(input.hostId);
    ctx.model.get(input.equipmentId);
    ctx.model.get(input.inlet.elementId);
    if ((input.drawingInputs?.length ?? 0) > 32) throw new ScriptRunError("Pin at most 32 source drawings for one penetration request.");
    return onWorking(ctx, "documents.penetrationRequest", (model) => draftPenetrationRequest(model, structuredClone(input)));
  },

  /** Inspect explicit pins only. The host resolves bytes and people approve actions. */
  reviewDrawingBasis(receipt: DrawingIntakeReceipt, setup: DrawingCoordinateSetup) {
    return reviewDrawingCoordinates(receipt, setup);
  },

  reviewDrawingChange(before: AlignedDrawingReviewInput, after: AlignedDrawingReviewInput, options: { readonly gridMm: number; readonly targets?: readonly DrawingImpactTarget[] }) {
    return reviewAlignedDrawingRevisions(before, after, options);
  },

  coordinatedOpenings(register: readonly CoordinationRegisterItem[], current: readonly CoordinationInput[]) {
    if (register.length > 2000 || current.length > 10_000) throw new ScriptRunError("Review at most 2,000 openings and 10,000 current inputs at once.");
    // The kernel canonicalizer intentionally rejects objects whose prototype is not local to its realm.
    return acceptedCoordinationOpenings(structuredClone(register), structuredClone(current));
  },

  coordinationRegisterImpact(register: readonly CoordinationRegisterItem[], current: readonly CoordinationInput[], proposed: readonly CoordinationInput[]) {
    if (register.length > 2000 || current.length > 10_000 || proposed.length > 10_000) throw new ScriptRunError("Review at most 2,000 coordination items and 10,000 inputs per revision at once.");
    return previewCoordinationRegisterImpact(structuredClone(register), structuredClone(current), structuredClone(proposed));
  },

  /** Propose the scope for a human review, never issue a file or approve a selection. */
  handoffScope(ctx: ScriptContext, input: { readonly targetDiscipline: string; readonly sheets: readonly string[]; readonly sources: readonly CoordinationSourceRef[] }) {
    const targetDiscipline = input.targetDiscipline.trim();
    if (!targetDiscipline || !input.sheets.length || input.sheets.length > 256 || !input.sources.length || input.sources.length > 256) {
      throw new ScriptRunError("Select a target discipline, sheets and exact coordination source references.");
    }
    const sheetIds = new Set<string>();
    const selected = input.sheets.map((id) => {
      const sheet = ctx.model.get(id);
      if (sheet.kind !== "sheet" || sheet.deleted || sheetIds.has(id)) throw new ScriptRunError("Pick distinct live sheet ids for the handoff.");
      sheetIds.add(id);
      return { id: sheet.id, title: sheet.title, number: sheet.number };
    });
    return { kind: "handoff_review_scope" as const, modelRevision: ctx.model.revision, targetDiscipline, sheets: selected,
      sources: input.sources.map(copyCoordinationSourceRef), approvalRequired: true as const };
  },

  /** Read an unsigned ledger over the slice; only the host can verify a signer's authority. */
  reviewSources(ctx: ScriptContext, rounds: readonly (Omit<ClarificationRound, "decisions"> & { readonly decisions: readonly Omit<ClarificationDecision, "signature">[] })[], coordinationSources: readonly CoordinationSource[]) {
    for (const round of rounds) {
      ctx.model.get(round.questionId);
      for (const decision of round.decisions) ctx.model.get(decision.determinationId);
    }
    const model = onWorking(ctx, "documents.reviewSources", (working) => working);
    return buildSourceReconciliation(model, rounds, coordinationSources);
  },
};
