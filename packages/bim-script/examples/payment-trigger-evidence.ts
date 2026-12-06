// SPDX-License-Identifier: Apache-2.0
import { cost, defineScript, type PaymentTriggerEvidence, type PaymentTriggerPlan } from "@permitzip/bim-script";

const source = (id: string, marker: string, sourceLine: string) => ({ id, digest: "sha256:" + marker.repeat(64), revision: "01", sourceLine });
const contract = source("sample-contract", "1", "Contract#clause-4");
const approval = source("sample-approval", "2", "Decision#4");
const delivered = source("sample-delivery-letter", "3", "Letter#page-1");
const review = source("sample-acceptance-review", "4", "Decision#page-1");

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // Synthetic citations. Use independently retained pins and byte observations for a real review.
    const plan: PaymentTriggerPlan = { format: "mutiny-payment-trigger-plan/v1", projectId: "sample-site", scopeId: "sample-package",
      contract, procurementReceiptId: null, milestones: [{ id: "delivery", trigger: "delivery", percentBasisPoints: 2500,
        approval, requiredDocuments: ["delivery letter"], plannedEvent: null }] };
    const pin = { plan, digest: cost.paymentTriggerPlanDigest(plan) };
    const register: PaymentTriggerEvidence = { format: "mutiny-payment-trigger-evidence/v1", planDigest: pin.digest,
      entries: [{ milestoneId: "delivery", slot: "delivery letter", document: delivered, receivedOn: "2027-01-21",
        review: { decision: "accepted", decisionOn: "2027-01-22", source: review } }] };
    const result = cost.reviewPaymentTriggers(pin, { register, digest: cost.paymentTriggerEvidenceDigest(register) },
      [contract, approval, delivered, review].map(({ id, revision, digest }) => ({ id, revision, digest })));
    ctx.report("Contract milestone evidence", { receiptId: result.receiptId,
      rows: result.rows.map(({ id, trigger, percentBasisPoints, status, invoiceCreated, milestoneMarkedComplete, payableDetermined }) =>
        ({ id, trigger, percentBasisPoints, status, invoiceCreated, milestoneMarkedComplete, payableDetermined })) });
  },
});
