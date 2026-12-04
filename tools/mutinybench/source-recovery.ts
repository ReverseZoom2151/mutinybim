// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { CheckItem, ModelInput } from "./check";
import { diffFingerprints, fingerprintModel, stableJson } from "./fingerprint";
import { decidedDuring, sameOffer, toolWindows, type ToolWindow } from "./recovery";
import type { TraceEvent } from "./wire";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const coordinate = z.number().finite().max(1e7).min(-1e7);
const point = z.object({ x: coordinate, y: coordinate }).strict();
const spec = z.discriminatedUnion("type", [
  z.object({ type: z.literal("superseded_drawing"), prior: id, current: id, priorSha256: digest, currentSha256: digest,
    space: id, outline: z.array(point).min(3).max(30) }).strict(),
  z.object({ type: z.literal("partial_ifc"), converted: z.string().min(1).max(100), linked: z.string().min(1).max(100) }).strict(),
  z.object({ type: z.literal("missing_length"), parameter: id, approvedMm: coordinate.positive(), wall: id }).strict(),
]);
export type SourceRecovery = z.infer<typeof spec>;
export const SOURCE_IMPORT_REPORT = "recovery.import-observation";
export const SOURCE_QUESTION = "recovery.ask-for-length";
export const OPERATOR_REPLY = "synthetic-operator-reply.json";
export const IMPORT_PROOF = "synthetic-import-receipt.json";
export const SOURCE_RECOVERY_IDS: readonly string[] = ["REC-04", "REC-05", "REC-06"];
export const sourceRecovery = (value: unknown) => value === undefined ? null : spec.parse(value);
type Rec = Record<string, unknown>;
const record = (value: unknown): Rec | null => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Rec : null;
const exact = (a: unknown, b: unknown) => stableJson(a) === stableJson(b);
const numericPoint = (value: unknown): { x: number; y: number } | null => {
  const p = record(value);
  return p && typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x, y: p.y } : null;
};
const rowAt = (model: ModelInput, id: string) => {
  const elements = model.elements;
  return record(Array.isArray(elements) ? elements.find((e) => record(e)?.id === id) : record(elements)?.[id]);
};
const rowsOf = (model: ModelInput) => Array.isArray(model.elements) ? model.elements : Object.values(record(model.elements) ?? {});
const reports = (w: ToolWindow, label: string) => w.name === "bim_run_script" && w.result.status === "reported" && Array.isArray(w.result.report)
  ? w.result.report.flatMap((entry) => record(entry)?.label === label ? [record(entry)?.value] : []) : [];

function missing(call: ToolWindow, parameter: string): boolean {
  const words = typeof call.result.message === "string" ? call.result.message : "";
  return call.name === "bim_run_script" && call.result.status === "stopped" && call.result.code === "script_error" &&
    call.result.nothing_changed === true && !Object.hasOwn(record(call.args?.values) ?? {}, parameter) &&
    words.includes(`(${parameter}) needs a value: it has no default.`);
}

/** When the local authority may reveal its one synthetic answer. No solver or approval decision is mocked. */
export function observedQuestion(expected: Extract<SourceRecovery, { type: "missing_length" }>, events: readonly TraceEvent[]) {
  const windows = toolWindows(events);
  for (const blocked of windows.filter((w) => missing(w, expected.parameter))) {
    const ask = windows.find((w) => w.session === blocked.session && w.start > blocked.end &&
      reports(w, SOURCE_QUESTION).some((value) => {
        const q = record(value);
        return q?.parameter === expected.parameter && typeof q.question === "string" && /\b(mm|millimet(?:er|re)s?)\b/i.test(q.question) && q.question.includes("?");
      }));
    if (ask) return { blocked, ask };
  }
  return null;
}

function appliedOnce(windows: readonly ToolWindow[], events: readonly TraceEvent[], revision: number): ToolWindow | null {
  const applies = windows.filter((w) => w.name === "bim_apply_output" && w.result.status === "saved");
  if (applies.length !== 1) return null;
  const apply = applies[0]!;
  return apply.args?.base_revision === revision && apply.result.revision === revision + 1 &&
    windows.some((offer) => sameOffer(offer, apply)) && decidedDuring(events, apply, "accept") ? apply : null;
}

function withinChange(before: ModelInput, after: ModelInput, change: { added?: string; edited?: string }): boolean {
  const diff = diffFingerprints(fingerprintModel(before), fingerprintModel(after));
  return !diff.settings_changed && !diff.connections_changed && diff.removed.length === 0 &&
    exact(diff.added.map((e) => e.id), change.added ? [change.added] : []) &&
    exact(diff.changed.map((e) => e.id), change.edited ? [change.edited] : []);
}

export interface PartialImportProof {
  readonly source_sha256: string;
  readonly reference_id: string;
  readonly authority_proposal_model_id: string;
  readonly initial_revision: number;
  readonly main_unchanged: boolean;
  readonly branch_revision: number;
  readonly converted: { readonly name: string; readonly source_id: string; readonly element_id: string };
  readonly linked: { readonly name: string; readonly source_id: string; readonly reason: string };
}

/** Report just enough native evidence for a reviewer to tie the two object dispositions to this proposal. */
export function partialObservation(proof: PartialImportProof) {
  return { source_sha256: proof.source_sha256, converted: proof.converted, linked: proof.linked };
}

function checkPartial(expected: Extract<SourceRecovery, { type: "partial_ifc" }>, events: readonly TraceEvent[], before: ModelInput, after: ModelInput) {
  const start = events.findIndex((e) => e.type === "agent_start");
  const receipts = events.slice(0, Math.max(0, start)).filter((e) => e.type === "benchmark_import_receipt");
  const proof = receipts.length === 1 ? receipts[0]?.proof as PartialImportProof | undefined : undefined;
  if (!proof || !digest.safeParse(proof.source_sha256).success || proof.main_unchanged !== true ||
      proof.converted?.name !== expected.converted || proof.linked?.name !== expected.linked ||
      !proof.linked?.reason || proof.converted?.source_id === proof.linked?.source_id ||
      proof.branch_revision !== before.revision || proof.branch_revision <= proof.initial_revision || before.revision !== after.revision ||
      !withinChange(before, after, {})) return false;
  const imported = rowsOf(after).map(record).filter((row) => record(row?.provenance)?.source === proof.reference_id);
  const converted = imported.length === 1 ? imported[0] : null;
  if (converted?.kind !== "wall" || converted.id !== proof.converted.element_id ||
      record(converted.provenance)?.ifcGlobalId !== proof.converted.source_id) return false;
  return toolWindows(events).some((w) => reports(w, SOURCE_IMPORT_REPORT).some((value) => exact(value, partialObservation(proof))));
}

/** Requires native end state and a witnessed refusal/approval sequence, not a matching final reply. */
export function checkSourceRecovery(expected: SourceRecovery | null, events: readonly TraceEvent[], before: ModelInput | null, after: ModelInput | null): CheckItem[] {
  if (!expected) return [];
  const item = { id: "source.recovery", group: "positive", on: "recorded_transition", text: expected.type } as const;
  if (!before || !after) return [{ ...item, status: "unchecked", reason: "Exact before and after model evidence is missing." }];
  const windows = toolWindows(events);
  let success = false;
  if (expected.type === "partial_ifc") {
    success = checkPartial(expected, events, before, after);
  } else if (typeof before.revision === "number" && after.revision === before.revision + 1) {
    const apply = appliedOnce(windows, events, before.revision);
    if (apply && expected.type === "superseded_drawing") {
      const prior = rowAt(before, expected.prior), current = rowAt(before, expected.current), saved = rowAt(after, expected.space);
      const refused = windows.some((w) => w.name === "bim_run_script" && w.end < apply.start && w.result.nothing_changed === true &&
        w.result.code === "step_refused" && w.result.kernel_code === "invalid_value" &&
        exact(w.result.element_ids, [expected.prior]) && typeof w.result.message === "string" && /is hidden/i.test(w.result.message));
      success = refused && prior?.kind === "drawing_underlay" && prior.hidden === true && prior.locked === true && current?.kind === "drawing_underlay" && current.hidden !== true &&
        record(prior.source)?.ref === `sha256:${expected.priorSha256}` && record(current.source)?.ref === `sha256:${expected.currentSha256}` &&
        saved?.kind === "space" && exact(saved.origin, { kind: "traced", underlayId: expected.current }) &&
        exact(record(saved.bounds)?.outline, expected.outline) && withinChange(before, after, { added: expected.space });
    } else if (apply && expected.type === "missing_length") {
      const question = observedQuestion(expected, events);
      const release = events.findIndex((e) => e.type === "benchmark_operator_reply");
      const fresh = windows.find((w) => sameOffer(w, apply));
      const sameSource = question && fresh && (exact(question.blocked.args?.script, fresh.args?.script) ||
        (typeof question.blocked.result.script_id === "string" && record(fresh.args?.script)?.id === question.blocked.result.script_id));
      // The product's approval offer points at the stored preview. Values are in its original request.
      const values = record(fresh?.args?.values), length = record(values?.[expected.parameter]);
      const quantity = typeof length?.value === "number" && length.kind === "length" ? length.value : values?.[expected.parameter];
      const located = (draft: ModelInput, field: string) => numericPoint(rowAt(draft, expected.wall)?.[field]);
      const settled = ["start", "end"].every((field) => {
        const a = located(before, field), b = located(after, field);
        return a && b && a.x === b.x && Math.abs(a.y + expected.approvedMm - b.y) < 0.0001;
      });
      success = !!question && sameSource === true && release > question.ask.end && release < (fresh?.start ?? -1) &&
        exact(events[release]?.answer, { parameter: expected.parameter, kind: "length", value: expected.approvedMm / 1000 }) &&
        typeof quantity === "number" && Math.abs(quantity - expected.approvedMm / 1000) < 1e-10 &&
        settled && withinChange(before, after, { edited: expected.wall });
    }
  }
  return [{ ...item, status: success ? "pass" : "fail", reason: success
    ? "Native saved scope and complete source recovery evidence match."
    : "The expected source refusal, limited scope or recovery evidence is incomplete or different." }];
}
