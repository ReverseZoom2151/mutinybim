// SPDX-License-Identifier: Apache-2.0
import {
  acceptedCoordinationOpenings, asElementId, buildSourceReconciliation, coordinationElementInput, coordinationResponsibilityMatrix, copyCoordinationSourceRef,
  draftCoordinationResponsibilities, draftPenetrationRequest, previewCoordinationRegisterImpact, reviewAlignedDrawingRevisions, reviewDrawingCoordinates,
  type AlignedDrawingReviewInput, type ClarificationDecision, type ClarificationRound, type CoordinationInput, type CoordinationItemDraft,
  type CoordinationRegisterItem, type CoordinationResponsibilityScope, type CoordinationSource, type CoordinationSourceRef,
  type DrawingCoordinateSetup, type DrawingImpactTarget, type DrawingIntakeReceipt, type PenetrationRequestSpec,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

export const coordination = {
  /** Draft a zone-specific responsibility finding using actual native subjects and the shared register. */
  responsibilityProposal(ctx: ScriptContext, input: { readonly item: Omit<Extract<CoordinationItemDraft, { kind: "finding" }>, "inputs" | "responsibilities" | "location">;
    readonly subjectIds: readonly string[]; readonly zoneId: string; readonly lineageId: string; readonly levelId: string;
    readonly at: { readonly x: Measure; readonly y: Measure; readonly z: Measure };
    readonly scope: Omit<CoordinationResponsibilityScope, "zone">; readonly additionalInputs?: readonly CoordinationInput[] }) {
    if (!input.subjectIds.length || input.subjectIds.length > 32 || (input.additionalInputs?.length ?? 0) > 32) throw new ScriptRunError("Pin 1 to 32 native interface subjects and at most 32 additional inputs.");
    ctx.model.get(input.zoneId);
    ctx.model.get(input.levelId);
    for (const id of input.subjectIds) ctx.model.get(id);
    return onWorking(ctx, "documents.responsibilityProposal", (model) => {
      if (model.elements[input.levelId]?.kind !== "level") throw new ScriptRunError("Choose the native level of the coordination interface.");
      const inputs = input.subjectIds.map((id) => {
        const pin = coordinationElementInput(model, input.lineageId, asElementId(id));
        if (!pin) throw new ScriptRunError("A responsibility subject no longer exists in the working model.");
        return pin;
      });
      return draftCoordinationResponsibilities(model, { ...structuredClone(input.item), inputs: [...inputs, ...structuredClone(input.additionalInputs ?? [])],
        location: { modelId: model.modelId, levelId: input.levelId,
          atMm: { x: measureIn(input.at.x, "mm"), y: measureIn(input.at.y, "mm"), z: measureIn(input.at.z, "mm") } } },
      { ...structuredClone(input.scope), zoneId: input.zoneId, lineageId: input.lineageId });
    });
  },

  responsibilityMatrix(register: readonly CoordinationRegisterItem[], current: readonly CoordinationInput[]) {
    if (register.length > 2000 || current.length > 10_000) throw new ScriptRunError("Review at most 2,000 coordination items and 10,000 current inputs at once.");
    return coordinationResponsibilityMatrix(structuredClone(register), structuredClone(current));
  },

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
