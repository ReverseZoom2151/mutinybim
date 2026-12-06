/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash, webcrypto } from "node:crypto";
import { canonicalBytes } from "../src/authorship/canonical";
import { milestoneApprovalBinding, reviewContractMilestoneReadiness, type MilestoneApprovalAuthority } from "../src/cost/milestone-readiness";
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

const observedFinal = observe(contract, approval, decision, submittal);
const recorded = reviewPaymentTriggers(pin, evidence(accepted), observedFinal, ledger);
const baseReadiness = { plan: pin, evidence: evidence(accepted), observed: observedFinal, procurement: ledger, asOf: "2020-02-01" };
const issuedOn = "2020-01-31", validThrough = "2020-02-01";
const binding = milestoneApprovalBinding(recorded, recorded.rows[0]!, issuedOn, validThrough);
const digestOf = (bytes: Uint8Array) => "sha512:" + createHash("sha512").update(bytes).digest("hex");
const proof = { milestoneId: "accept", issuedOn, validThrough, envelope: {
  v: 1, alg: "ml-dsa-87", provider: "local.test", keyId: "fixture",
  signer: { kind: "person", provider: "local.test", subject: "reviewer", keyId: "fixture" },
  payloadDigest: digestOf(canonicalBytes(binding)), signature: "c2FtcGxl", signedAt: "2020-01-31T12:00:00Z",
} };
const runReadiness = (proofs: readonly typeof proof[]) => reviewContractMilestoneReadiness({ ...baseReadiness, proofs });

test("records exact evidence, but missing provider, missing proof, expiry and future evidence never make a payment ready", async () => {
  await expect(runReadiness([])).resolves.toMatchObject({ rows: [{ standing: "missing_proof", ...none }] });
  await expect(runReadiness([proof])).resolves.toMatchObject({ rows: [{ standing: "proof_unverifiable", ...none }] });
  const called = jest.fn(async () => "verified" as const);
  await expect(reviewContractMilestoneReadiness({ ...baseReadiness, asOf: "2020-02-02", proofs: [proof] }, { verifyApproval: called }))
    .resolves.toMatchObject({ rows: [{ standing: "expired_proof", ...none }] });
  await expect(reviewContractMilestoneReadiness({ ...baseReadiness, asOf: "2020-01-28", proofs: [proof] }, { verifyApproval: called }))
    .resolves.toMatchObject({ rows: [{ standing: "future_evidence", ...none }] });
  await expect(reviewContractMilestoneReadiness({ ...baseReadiness, asOf: "2020-01-30", proofs: [proof] }, { verifyApproval: called }))
    .resolves.toMatchObject({ rows: [{ standing: "future_proof", ...none }] });
  expect(called).not.toHaveBeenCalled();
});

test("refuses unsupported classical or replayed evidence before a host decision", async () => {
  const called = jest.fn(async () => "verified" as const);
  const reviewProof = (one: typeof proof) => reviewContractMilestoneReadiness({ ...baseReadiness, proofs: [one] }, { verifyApproval: called });
  await expect(reviewProof({ ...proof, envelope: { ...proof.envelope, alg: "ed25519" } })).resolves.toMatchObject({ rows: [{ standing: "unsupported_proof" }] });
  await expect(reviewProof({ ...proof, validThrough: "2020-02-02" })).resolves.toMatchObject({ rows: [{ standing: "wrong_payload" }] });
  await expect(reviewProof({ ...proof, issuedOn: "2020-01-29" })).resolves.toMatchObject({ rows: [{ standing: "proof_predates_evidence" }] });
  expect(called).not.toHaveBeenCalled();
  const host: MilestoneApprovalAuthority = { verifyApproval: async ({ asOf, payload }) => {
    expect(asOf).toBe("2020-02-01");
    expect(digestOf(payload)).toBe(proof.envelope.payloadDigest);
    return "revoked";
  } };
  await expect(reviewContractMilestoneReadiness({ ...baseReadiness, proofs: [proof] }, host))
    .resolves.toMatchObject({ rows: [{ standing: "revoked_proof", ...none }] });
});

// Node 22 remains supported as an explicit no-PQC-provider runtime. The real synthetic
// provider witness runs only on Node versions with Web Crypto ML-DSA support.
const [major, minor] = process.versions.node.split(".").map(Number);
const canExercisePqc = major! > 24 || (major === 24 && minor! >= 7);
(canExercisePqc ? test : test.skip)("an independent synthetic post-quantum provider proves exact readiness, never dispatch or completion", async () => {
  const algorithm = "ML-DSA-87";
  const pair = await webcrypto.subtle.generateKey(algorithm, false, ["sign", "verify"]);
  if (!("privateKey" in pair)) throw new Error("Expected an ephemeral test key pair.");
  const bytes = Uint8Array.from(canonicalBytes(binding));
  const signature = await webcrypto.subtle.sign(algorithm, pair.privateKey, bytes);
  let live = true;
  const host: MilestoneApprovalAuthority = { async verifyApproval({ binding: checked, payload, envelope }) {
    if (!live) return "revoked";
    if (checked.scope.projectId !== "demo" || checked.milestoneId !== "accept" || envelope.signer.subject !== "reviewer") return "invalid";
    return (await webcrypto.subtle.verify(algorithm, pair.publicKey, Buffer.from(envelope.signature, "base64url"), Uint8Array.from(payload))) ? "verified" : "invalid";
  } };
  const signed = { ...proof, envelope: { ...proof.envelope, signature: Buffer.from(signature).toString("base64url") } };
  await expect(reviewContractMilestoneReadiness({ ...baseReadiness, proofs: [signed] }, host))
    .resolves.toMatchObject({ rows: [{ standing: "verified_evidence_ready_for_review", proofDigest: signed.envelope.payloadDigest, ...none }] });
  const replaced = { ...signed, envelope: { ...signed.envelope,
    signature: (signed.envelope.signature.startsWith("A") ? "B" : "A") + signed.envelope.signature.slice(1) } };
  await expect(reviewContractMilestoneReadiness({ ...baseReadiness, proofs: [replaced] }, host))
    .resolves.toMatchObject({ rows: [{ standing: "proof_unverifiable", ...none }] });
  live = false;
  await expect(reviewContractMilestoneReadiness({ ...baseReadiness, proofs: [signed] }, host))
    .resolves.toMatchObject({ rows: [{ standing: "revoked_proof", ...none }] });
});
