// SPDX-License-Identifier: Apache-2.0
import {
  acceptedCoordinationOpenings, asElementId, buildSourceReconciliation, copyCoordinationSourceRef, prepareCoordinationIssuePacket,
  prepareCoordinationIssueResponse, previewCoordinationRegisterImpact, reviewAlignedDrawingRevisions, reviewDrawingCoordinates, trackCoordinationItem,
  type AlignedDrawingReviewInput, type ClarificationDecision, type ClarificationRound, type CoordinationInput, type CoordinationRegisterItem,
  type CoordinationSource, type CoordinationSourceRef, type DrawingCoordinateSetup, type DrawingImpactTarget, type DrawingIntakeReceipt,
  type CoordinationIssueSelection, type CoordinationIssueResponseDraft,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

type IssuePacketPreview = { readonly item: CoordinationRegisterItem; readonly current: readonly CoordinationInput[]; readonly selection: CoordinationIssueSelection }
  | { readonly example: "synthetic-sleeve" };

function sleeveExchangeSample() {
  const frame = { modelId: "exchange-sample-model", levelId: "sample-level" };
  const host = { modelId: frame.modelId, lineageId: "sample-lineage", elementId: asElementId("sample-host") };
  const anchor = { x: 900, y: 1200, z: 1500 };
  const current = [{ ...host, kind: "element", modelRevision: 7, elementVersion: 4 }] as const;
  const item = trackCoordinationItem({ id: "sample-sleeve", kind: "opening", title: "Synthetic internal working item",
    location: { ...frame, atMm: anchor }, ownerId: "sample-mechanical", discipline: "mechanical",
    inputs: current, opening: { mark: "EX-17", host, profile: { kind: "circle", diameterMm: 125 } } });
  const selection = { publicTitle: "EX-17 | sleeve position review", publicNote: "Please confirm the indicated position against the host revision.",
    preparedBy: "Sample Coordinator", preparedAt: "2026-01-01T10:00:00Z", evidenceIndices: [0],
    view: { kind: "camera", eyeMm: { x: 2800, y: 800, z: 1800 }, targetMm: anchor, up: { x: 0, y: 0, z: 1 } } } as const;
  return { item, current, selection: { ...selection, evidenceIndices: [...selection.evidenceIndices] } };
}

export const coordination = {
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

  /** Prepare the named public projection, not a change to the original register. */
  coordinationIssuePacket(input: IssuePacketPreview) {
    const { item, current, selection } = "example" in input ? sleeveExchangeSample() : structuredClone(input);
    if (item.basis.inputs.length > 10_000 || current.length > 10_000) throw new ScriptRunError("Review at most 10,000 coordination inputs at once.");
    return prepareCoordinationIssuePacket(item, current, selection);
  },

  /** Prepare a portable reply. The project owner imports it as evidence, not an approval. */
  coordinationIssueResponse(packet: unknown, draft: CoordinationIssueResponseDraft) {
    return prepareCoordinationIssueResponse(structuredClone(packet), structuredClone(draft));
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
