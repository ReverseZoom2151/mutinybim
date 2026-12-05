// SPDX-License-Identifier: Apache-2.0
import { paymentTriggerEvidenceDigest, paymentTriggerPlanDigest, reviewPaymentTriggers,
  type PaymentObservedDocument, type PaymentTriggerEvidence, type PaymentTriggerPlan } from "../src/cost/payment-triggers";
import { procurementPlanDigest, reviewProcurementLedger, type ProcurementPlan } from "../src/cost/procurement";
import { costReportDigest, type CostReport } from "../src/cost/reconciliation";

const source = (id: string, marker: string) => ({ id, digest: "sha256:" + marker.repeat(64), revision: "01", sourceLine: "Example#4" });
const contract = source("contract", "1"), approval = source("approval", "2"), submittal = source("submittal", "3"), decision = source("decision", "4");
const scope = { projectId: "demo", scopeId: "test-package", basis: "direct costs", currency: "USD" };
const budget: CostReport = { id: "budget", revision: "01", kind: "approved_budget", scope, lines: [
  { category: "Testing", line: "Factory testing", sourceLine: "Budget!8", amount: { minor: 13000, currency: "USD" } },
] };
const estimate: CostReport = { ...budget, id: "estimate", kind: "detail_estimate",
  lines: [{ ...budget.lines[0]!, sourceLine: "Estimate!14", amount: { minor: 12500, currency: "USD" } }] };
const budgetPin = { report: budget, digest: costReportDigest(budget) }, estimatePin = { report: estimate, digest: costReportDigest(estimate) };
const procurementPlan: ProcurementPlan = {
  format: "mutiny-procurement-plan/v1", id: "procurement", revision: "01", priorReceiptId: null,
  budgetDigest: budgetPin.digest, estimateDigest: estimatePin.digest,
  schedule: { id: "calendar", revision: "01", digest: "sha256:" + "5".repeat(64) },
  entries: [{ itemKey: "factory-test", name: "Factory testing", category: "Testing", budgetLine: "Factory testing", estimateLine: "Estimate!14",
    source: source("sample-offer", "6"), exclusionReason: "No building geometry.",
    plannedEvent: { eventId: "workshop-test", sourceLine: "Schedule!12", description: "Witness factory testing",
      date: { timing: "planned", date: "2020-01-28" } } }],
};
const ledger = reviewProcurementLedger(budgetPin, estimatePin, { plan: procurementPlan, digest: procurementPlanDigest(procurementPlan) });
const plan: PaymentTriggerPlan = { format: "mutiny-payment-trigger-plan/v1", projectId: "demo", scopeId: "test-package", contract,
  procurementReceiptId: ledger.receiptId, milestones: [{ id: "accept", trigger: "acceptance", percentBasisPoints: 2500, approval,
    requiredDocuments: ["report"], plannedEvent: { itemKey: "factory-test", eventId: "workshop-test" } }] };
const pin = { plan, digest: paymentTriggerPlanDigest(plan) };
const noEvidence: PaymentTriggerEvidence = { format: "mutiny-payment-trigger-evidence/v1", planDigest: pin.digest, entries: [] };
const accepted: PaymentTriggerEvidence = { ...noEvidence, entries: [{ milestoneId: "accept", slot: "report", document: submittal, receivedOn: "2020-01-29",
  review: { decision: "accepted", decisionOn: "2020-01-30", source: decision } }] };
const evidence = (register: PaymentTriggerEvidence) => ({ register, digest: paymentTriggerEvidenceDigest(register) });
const observe = (...records: PaymentObservedDocument[]) => records.map(({ id, revision, digest }) => ({ id, revision, digest }));
const none = { invoiceCreated: false, milestoneMarkedComplete: false, payableDetermined: false };

test("a dated planning event is never completion, even when the approval is observed", () => {
  const result = reviewPaymentTriggers(pin, evidence(noEvidence), observe(contract, approval), ledger);
  expect(result.rows).toEqual([expect.objectContaining({ status: "awaiting_evidence", percentBasisPoints: 2500,
    plannedEvent: { itemKey: "factory-test", eventId: "workshop-test", date: { timing: "planned", date: "2020-01-28" } }, ...none })]);
  expect(result.rows[0]?.documents[0]?.status).toBe("missing");
  expect(JSON.stringify(result)).not.toContain("13000");
});

test("a verified cited acceptance remains evidence only and binds exact observations in a stable receipt", () => {
  const a = reviewPaymentTriggers(pin, evidence(accepted), observe(contract, approval, decision, submittal), ledger);
  const b = reviewPaymentTriggers(pin, evidence(accepted), observe(submittal, decision, approval, contract), ledger);
  expect(a).toEqual(b);
  expect(a.rows[0]).toMatchObject({ status: "accepted_evidence_recorded", ...none });
  expect(a.rows[0]?.documents[0]).toMatchObject({ status: "accepted", observedDigest: submittal.digest, observedReviewDigest: decision.digest });
});

test("stale approval, changed submittal, missing decision and rejected evidence are distinguishable", () => {
  const changed = source("submittal", "7"), alsoChanged = source("submittal", "8");
  const result = (...records: PaymentObservedDocument[]) => reviewPaymentTriggers(pin, evidence(accepted), observe(...records), ledger);
  expect(result(contract, submittal, decision).rows[0]?.status).toBe("unverified_approval");
  const wrong = result(contract, approval, changed, decision);
  expect(wrong.rows[0]?.documents[0]?.status).toBe("unverified_document");
  expect(wrong.receiptId).not.toBe(result(contract, approval, alsoChanged, decision).receiptId);
  expect(result(contract, approval, submittal).rows[0]?.documents[0]?.status).toBe("unverified_review");
  const rejected = structuredClone(accepted);
  rejected.entries[0]!.review!.decision = "rejected";
  expect(reviewPaymentTriggers(pin, evidence(rejected), observe(contract, approval, submittal, decision), ledger).rows[0]?.status).toBe("rejected_evidence");
});

test("refuses a stale plan, changed receipt, unverifiable link and duplicate document slots", () => {
  const changedPlan = { ...plan, contract: source("contract", "7") };
  expect(() => reviewPaymentTriggers({ ...pin, plan: changedPlan }, evidence(noEvidence), [], ledger)).toThrow(/same revision/u);
  expect(() => reviewPaymentTriggers({ plan: changedPlan, digest: paymentTriggerPlanDigest(changedPlan) }, evidence(noEvidence), [], ledger)).toThrow(/same revision/u);
  expect(() => reviewPaymentTriggers(pin, evidence(noEvidence), [], { ...ledger, rows: [] })).toThrow(/planning receipt changed/u);
  expect(() => reviewPaymentTriggers(pin, evidence(noEvidence), [])).toThrow(/procurement receipt/u);
  const wrongEvent = structuredClone(plan);
  wrongEvent.milestones[0]!.plannedEvent!.eventId = "not-in-ledger";
  const wrongDigest = paymentTriggerPlanDigest(wrongEvent);
  expect(() => reviewPaymentTriggers({ plan: wrongEvent, digest: wrongDigest }, evidence({ ...noEvidence, planDigest: wrongDigest }), [], ledger)).toThrow(/missing or omitted/u);
  expect(() => reviewPaymentTriggers(pin, evidence({ ...accepted, entries: [...accepted.entries, ...accepted.entries] }), [], ledger)).toThrow(/distinct/u);
});
