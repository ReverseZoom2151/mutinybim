// SPDX-License-Identifier: Apache-2.0
import {
  acceptedCoordinationOpenings, buildSourceReconciliation, copyCoordinationSourceRef, previewCoordinationRegisterImpact, reviewAlignedDrawingRevisions, reviewDrawingCoordinates,
  type AlignedDrawingReviewInput, type ClarificationDecision, type ClarificationRound, type CoordinationInput, type CoordinationRegisterItem,
  type CoordinationSource, type CoordinationSourceRef, type DrawingCoordinateSetup, type DrawingImpactTarget, type DrawingIntakeReceipt,
  originalVerificationPlan, type OriginalVerificationScope,
  issuedPackageScopePlan, type IssuedPackageScope,
  drawingRevisionSheetLinks, reviewDrawingRevision, type DrawingRevisionForReview, type DrawingRevisionReview,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

export const coordination = {
  /** A preview of explicit original pins and roles. It never authenticates sources or signatures. */
  originalVerification(scope: OriginalVerificationScope) {
    return originalVerificationPlan(structuredClone(scope));
  },

  /** Propose the exact next issue slot and distribution scope without issuing anything. */
  issuedPackageScope(scope: IssuedPackageScope) {
    return issuedPackageScopePlan(structuredClone(scope));
  },

  /** Show authored links and current target versions. A script cannot accept the source or release a package. */
  reviewRevisionIssue(ctx: ScriptContext, input: DrawingRevisionReview | { readonly demo: { readonly levelId: string; readonly elementId: string } }) {
    return onWorking(ctx, "documents.reviewRevisionIssue", (model) => {
      let review: DrawingRevisionReview;
      if ("demo" in input) {
        const row = ctx.model.get(input.demo.elementId);
        const frame = { levelId: input.demo.levelId, modelId: model.modelId };
        const sample = (tag: "a" | "b", y: number): DrawingRevisionForReview => {
          const receiptId = `synthetic-drawing-${tag}`;
          return { source: { key: "synthetic-drawing", revision: tag.toUpperCase(), digest: `sha256:${tag.repeat(64)}`, format: "dxf" },
            frame, receiptId, coordinateSetupId: `synthetic-frame-${tag}`,
            features: [{ id: `${receiptId}-feature`, localKey: "31", handle: "31", layer: "STUDIO", kind: "line",
              closed: false, points: [{ x: 200, y, z: 0 }, { x: 1000, y, z: 0 }] }] };
        };
        const before = sample("a", 0);
        review = reviewDrawingRevision(before, sample("b", 50), { gridMm: 0.1, targets: [{ frame, elementId: row.id,
          elementVersion: row.version, role: "installation", drawingInputs: [{
            receiptId: before.receiptId, featureId: before.features[0]!.id, localKey: "31", handle: "31",
          }] }] });
      } else {
        review = structuredClone(input);
        for (const change of review.changes) for (const { ref } of change.impacts) ctx.model.get(ref.elementId);
      }
      return { status: "unissued_review" as const, modelRevision: model.revision, reviewId: review.id,
        changes: drawingRevisionSheetLinks(model, review), coverage: "Authored view links in the script's model slice only." };
    });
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
