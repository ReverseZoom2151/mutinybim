// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { CONTENT_DIGEST_RE } from "../graph/document-evidence";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { type ProcurementLedger } from "./procurement";

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(CONTENT_DIGEST_RE);
const source = z.strictObject({ id: label, revision: label, digest, sourceLine: label });
const milestone = z.strictObject({
  id: label, trigger: z.enum(["advance", "delivery", "commissioning", "acceptance"]),
  percentBasisPoints: z.number().int().min(1).max(10_000), approval: source,
  requiredDocuments: z.array(label).min(1).max(12),
  plannedEvent: z.strictObject({ itemKey: label, eventId: label }).nullable(),
});
const contractPlan = z.strictObject({
  format: z.literal("mutiny-payment-trigger-plan/v1"), projectId: label, scopeId: label,
  contract: source, procurementReceiptId: digest.nullable(), milestones: z.array(milestone).max(60),
});
const evidenceEntry = z.strictObject({
  milestoneId: label, slot: label, document: source, receivedOn: z.iso.date(),
  review: z.strictObject({ decision: z.enum(["accepted", "rejected"]), decisionOn: z.iso.date(), source }).nullable(),
});
const evidenceRegister = z.strictObject({
  format: z.literal("mutiny-payment-trigger-evidence/v1"), planDigest: digest,
  entries: z.array(evidenceEntry).max(720),
});
const observedDocument = z.strictObject({ id: label, revision: label, digest });
export type PaymentTriggerPlan = z.input<typeof contractPlan>;
export type PaymentTriggerEvidence = z.input<typeof evidenceRegister>;
export type PaymentObservedDocument = z.input<typeof observedDocument>;
export type PinnedPaymentTriggerPlan = { readonly plan: PaymentTriggerPlan; readonly digest: string };
export type PinnedPaymentTriggerEvidence = { readonly register: PaymentTriggerEvidence; readonly digest: string };
type PaymentDocumentStatus = "missing" | "unverified_document" | "received" | "unverified_review" | "accepted" | "rejected";
type PaymentReviewStatus = "unverified_approval" | "rejected_evidence" | "accepted_evidence_recorded" | "awaiting_evidence";
const hash = (value: object) => payloadDigest(canonicalBytes(value));
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const key = (a: string, b: string) => JSON.stringify([a, b]);
const documentKey = ({ id, revision }: { id: string; revision: string }) => key(id, revision);
export const paymentTriggerPlanDigest = (plan: PaymentTriggerPlan): string => hash(contractPlan.parse(plan));
export const paymentTriggerEvidenceDigest = (register: PaymentTriggerEvidence): string => hash(evidenceRegister.parse(register));

/** Re-open cited contract rows and independently observed document digests. Nothing here executes or approves a payment. */
export function reviewPaymentTriggers(pinnedPlan: PinnedPaymentTriggerPlan, pinnedEvidence: PinnedPaymentTriggerEvidence,
  observed: readonly PaymentObservedDocument[], procurement?: ProcurementLedger) {
  const plan = contractPlan.parse(pinnedPlan.plan);
  const register = evidenceRegister.parse(pinnedEvidence.register);
  if (hash(plan) !== pinnedPlan.digest || hash(register) !== pinnedEvidence.digest || register.planDigest !== pinnedPlan.digest) {
    throw new Error("Use the exact contract plan and evidence register retained for the same revision.");
  }
  if ((procurement?.receiptId ?? null) !== plan.procurementReceiptId) throw new Error("Supply the exact named procurement receipt.");
  if (procurement) {
    const { receiptId, ...body } = procurement;
    if (procurement.format !== "mutiny-procurement-ledger/v1" || hash(body) !== receiptId || procurement.rows.length > 150
      || procurement.scope.projectId !== plan.projectId || procurement.scope.scopeId !== plan.scopeId) {
      throw new Error("The planning receipt changed or belongs to a different project or scope.");
    }
  }

  const documents = z.array(observedDocument).max(1_440).parse(observed);
  const seenDigests = new Map<string, string>();
  for (const document of documents) {
    const key = documentKey(document);
    if (seenDigests.has(key)) throw new Error("Give each observed document revision once.");
    seenDigests.set(key, document.digest);
  }
  const observedFor = (document: { id: string; revision: string }) => seenDigests.get(documentKey(document)) ?? null;
  const indexes = new Map<string, z.output<typeof milestone>>();
  let totalBasisPoints = 0;
  for (const row of plan.milestones) {
    if (indexes.has(row.id) || new Set(row.requiredDocuments).size !== row.requiredDocuments.length) {
      throw new Error("Use distinct milestone IDs and document slots.");
    }
    indexes.set(row.id, row);
    totalBasisPoints += row.percentBasisPoints;
  }
  if (totalBasisPoints > 10_000) throw new Error("The stated shares exceed 100 percent for this contract scope.");
  const slots = new Map<string, z.output<typeof evidenceEntry>>();
  for (const entry of register.entries) {
    const address = key(entry.milestoneId, entry.slot);
    if (!indexes.get(entry.milestoneId)?.requiredDocuments.includes(entry.slot) || slots.has(address)) {
      throw new Error("Each register row must name one distinct required document slot in this plan.");
    }
    if (entry.review && entry.review.decisionOn < entry.receivedOn) throw new Error("A review date cannot precede receipt of its document.");
    slots.set(address, entry);
  }
  const events = new Map(procurement?.rows.map((row) => [key(row.itemKey, row.event.eventId), row.event.date]) ?? []);
  const rows = [...plan.milestones].sort((a, b) => order(a.id, b.id)).map((row) => {
    const event = row.plannedEvent;
    const planning = event ? events.get(key(event.itemKey, event.eventId)) : undefined;
    if (event && !planning) throw new Error("A milestone references a missing or omitted planning event in the named ledger.");
    const observedContractDigest = observedFor(plan.contract), observedApprovalDigest = observedFor(row.approval);
    const approvalMatches = observedContractDigest === plan.contract.digest && observedApprovalDigest === row.approval.digest;
    const documents = [...row.requiredDocuments].sort(order).map((slot) => {
      const entry = slots.get(key(row.id, slot));
      const observedDigest = entry ? observedFor(entry.document) : null, observedReviewDigest = entry?.review ? observedFor(entry.review.source) : null;
      const status: PaymentDocumentStatus = !entry ? "missing" : observedDigest !== entry.document.digest ? "unverified_document"
        : !entry.review ? "received" : observedReviewDigest !== entry.review.source.digest ? "unverified_review" : entry.review.decision;
      return { slot, status, evidence: entry ?? null, observedDigest, observedReviewDigest };
    });
    const status: PaymentReviewStatus = !approvalMatches ? "unverified_approval" : documents.some((d) => d.status === "rejected") ? "rejected_evidence"
      : documents.every((d) => d.status === "accepted") ? "accepted_evidence_recorded" : "awaiting_evidence";
    return { id: row.id, trigger: row.trigger, percentBasisPoints: row.percentBasisPoints, approval: row.approval, approvalMatches, observedApprovalDigest,
      plannedEvent: event && planning ? { ...event, date: planning } : null,
      documents, status, invoiceCreated: false as const, milestoneMarkedComplete: false as const, payableDetermined: false as const };
  });
  const body = {
    format: "mutiny-payment-trigger-review/v1" as const, scope: { projectId: plan.projectId, scopeId: plan.scopeId },
    contract: plan.contract, observedContractDigest: observedFor(plan.contract), planDigest: pinnedPlan.digest, evidenceDigest: pinnedEvidence.digest,
    procurementReceiptId: plan.procurementReceiptId, rows,
    limits: ["Dates from the procurement ledger are planning context only.",
      "Cited decisions are records, not independent legal or financial approval. No invoice, completion or obligation is produced."],
  };
  return { ...body, receiptId: hash(body) };
}
export type PaymentTriggerReview = ReturnType<typeof reviewPaymentTriggers>;
