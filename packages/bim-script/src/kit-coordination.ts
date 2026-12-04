// SPDX-License-Identifier: Apache-2.0
import {
  acceptedCoordinationOpenings, buildSourceReconciliation, copyCoordinationSourceRef, drawingBundleSlotPath, parseDrawingBundleManifest,
  previewCoordinationRegisterImpact, reviewAlignedDrawingRevisions, reviewDrawingBundle, reviewDrawingCoordinates,
  type AlignedDrawingReviewInput, type ClarificationDecision, type ClarificationRound, type CoordinationInput, type CoordinationRegisterItem,
  type CoordinationSource, type CoordinationSourceRef, type DrawingCoordinateSetup, type DrawingImpactTarget, type DrawingIntakeReceipt,
} from "@permitzip/bim-kernel";
import { ScriptRunError, type ScriptContext } from "./context";
import { onWorking } from "./working";

export const coordination = {
  /** Inspect explicit pins only. The host resolves bytes and people approve actions. */
  reviewDrawingBasis(receipt: DrawingIntakeReceipt, setup: DrawingCoordinateSetup) {
    return reviewDrawingCoordinates(receipt, setup);
  },

  reviewDrawingChange(before: AlignedDrawingReviewInput, after: AlignedDrawingReviewInput, options: { readonly gridMm: number; readonly targets?: readonly DrawingImpactTarget[] }) {
    return reviewAlignedDrawingRevisions(before, after, options);
  },

  /** Inspect only explicitly supplied content, with no filesystem or model write. */
  inspectDrawingBundle(manifest: unknown, supplied: readonly { readonly path: string; readonly encoding: "utf8" | "base64"; readonly content: string }[]) {
    const parsed = parseDrawingBundleManifest(manifest);
    if (!Array.isArray(supplied) || supplied.length !== parsed.files.length) throw new ScriptRunError("Supply the contents of every drawing bundle slot exactly once.");
    const contents = new Map<string, Uint8Array>();
    let total = 0;
    for (const input of supplied) {
      if (!input || typeof input.path !== "string" || typeof input.content !== "string"
        || !["utf8", "base64"].includes(input.encoding)) throw new ScriptRunError("Supply each slot as exact UTF-8 text or Base64 bytes.");
      const path = drawingBundleSlotPath(input.path);
      if (contents.has(path)) throw new ScriptRunError(`The drawing slot ${path} was supplied more than once.`);
      if ((total += input.content.length) > 2 * 1024 * 1024) throw new ScriptRunError("Preview at most 2 MiB of explicitly encoded drawing content in a script. Use the local CAD bundle command for larger packages.");
      let bytes: Uint8Array;
      try {
        bytes = input.encoding === "utf8" ? new TextEncoder().encode(input.content) : Uint8Array.from(atob(input.content), (char) => char.charCodeAt(0));
      } catch { throw new ScriptRunError(`The encoded drawing content for ${input.path} isn't valid Base64.`); }
      contents.set(path, bytes);
    }
    return reviewDrawingBundle({ ...parsed, files: parsed.files.map((file) => {
      const original = contents.get(file.path);
      if (!original) throw new ScriptRunError(`Supply the exact contents matching drawing slot ${file.path}.`);
      return { ...file, original };
    }) });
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
