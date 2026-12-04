// SPDX-License-Identifier: Apache-2.0
import {
  acceptedCoordinationOpenings, buildDesignVarianceRegister, buildSourceReconciliation, copyCoordinationSourceRef, reviewAlignedDrawingRevisions, reviewDrawingCoordinates,
  type AlignedDrawingReviewInput, type ClarificationDecision, type ClarificationRound, type CoordinationInput, type CoordinationRegisterItem,
  type CoordinationSource, type CoordinationSourceRef, type DesignFactSelection, type DrawingCoordinateSetup, type DrawingImpactTarget, type DrawingIntakeReceipt,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

type ScriptClarificationRound = Omit<ClarificationRound, "decisions"> & { readonly decisions: readonly Omit<ClarificationDecision, "signature">[] };

export const coordination = {
  /** Preview selected native design facts. A script cannot verify signatures or approve deviations. */
  async reviewDesignVariances(ctx: ScriptContext, input: { readonly feasibility: readonly ScriptClarificationRound[];
    readonly detailed: readonly ScriptClarificationRound[]; readonly discipline: string; readonly reviewed: readonly DesignFactSelection[];
    readonly sources: readonly CoordinationSource[] }) {
    const [before, after] = await Promise.all([
      coordination.reviewSources(ctx, input.feasibility, input.sources), coordination.reviewSources(ctx, input.detailed, input.sources),
    ]);
    return { ...buildDesignVarianceRegister(before, after, input.discipline, input.reviewed, input.sources), approval: "host_review_required" as const };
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
    return acceptedCoordinationOpenings(register, current);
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
  reviewSources(ctx: ScriptContext, rounds: readonly ScriptClarificationRound[], coordinationSources: readonly CoordinationSource[]) {
    for (const round of rounds) {
      ctx.model.get(round.questionId);
      for (const decision of round.decisions) ctx.model.get(decision.determinationId);
    }
    const model = onWorking(ctx, "documents.reviewSources", (working) => working);
    return buildSourceReconciliation(model, rounds, coordinationSources);
  },
};
