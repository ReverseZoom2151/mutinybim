// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { readSignatureEnvelope } from "../authorship/envelope";
import { canonicalBytes, parseDigest, sha256HexOf } from "../authorship/canonical";
import type { SignatureEnvelope } from "../authorship/types";
import { CONTENT_DIGEST_RE } from "../graph/document-evidence";
import { reviewPaymentTriggers, type PaymentObservedDocument, type PinnedPaymentTriggerEvidence, type PinnedPaymentTriggerPlan } from "./payment-triggers";
import type { ProcurementLedger } from "./procurement";

const date = z.iso.date();
const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(CONTENT_DIGEST_RE);
const exactProof = z.strictObject({
  milestoneId: label, issuedOn: date, validThrough: date, envelope: z.unknown(),
});
type AuthorityStanding = "verified" | "revoked" | "invalid" | "unavailable";
type Standing = "underlying_evidence_not_ready" | "future_evidence" | "missing_proof" | "future_proof" | "expired_proof"
  | "proof_predates_evidence" | "unsupported_proof" | "wrong_payload" | "revoked_proof" | "proof_unverifiable" | "verified_evidence_ready_for_review";

type PaymentReview = ReturnType<typeof reviewPaymentTriggers>;
type Milestone = PaymentReview["rows"][number];

export interface MilestoneApprovalBinding {
  readonly format: "mutiny-milestone-readiness-binding/v1";
  readonly scope: PaymentReview["scope"];
  readonly contract: PaymentReview["contract"];
  readonly planDigest: string;
  readonly evidenceDigest: string;
  readonly reviewReceiptId: string;
  readonly milestoneId: string;
  readonly approval: Milestone["approval"];
  readonly issuedOn: string;
  readonly validThrough: string;
}
export interface MilestoneApprovalProof {
  readonly milestoneId: string;
  readonly issuedOn: string;
  readonly validThrough: string;
  readonly envelope: unknown;
}

/**
 * Trusted host adapter, not an agent input. Verify the approved cryptographic provider and signature
 * over the exact bytes, and re-check the signer's active authority to review this contract milestone
 * at asOf. A cited file, valid mathematical signature alone, or client-provided flag is insufficient.
 */
export interface MilestoneApprovalAuthority {
  verifyApproval(args: { readonly binding: MilestoneApprovalBinding; readonly payload: Uint8Array;
    readonly envelope: SignatureEnvelope; readonly asOf: string }): Promise<AuthorityStanding>;
}

export function milestoneApprovalBinding(review: PaymentReview, row: Milestone, issuedOn: string, validThrough: string): MilestoneApprovalBinding {
  return {
    format: "mutiny-milestone-readiness-binding/v1", scope: review.scope, contract: review.contract,
    planDigest: review.planDigest, evidenceDigest: review.evidenceDigest, reviewReceiptId: review.receiptId,
    milestoneId: row.id, approval: row.approval, issuedOn: date.parse(issuedOn), validThrough: date.parse(validThrough),
  };
}

async function matchBinding(bytes: Uint8Array, value: string): Promise<boolean | null> {
  const d = parseDigest(value);
  if (!d || !digest.safeParse(value).success) return false;
  if (d.alg === "sha256") return d.hex === sha256HexOf(bytes);
  const algorithm = d.alg === "sha384" ? "SHA-384" : "SHA-512";
  if (!globalThis.crypto?.subtle) return null;
  try {
    const hashed = await globalThis.crypto.subtle.digest(algorithm, Uint8Array.from(bytes).buffer);
    const hex = Array.from(new Uint8Array(hashed), (byte) => byte.toString(16).padStart(2, "0")).join("");
    return d.hex === hex;
  } catch {
    return null;
  }
}

/**
 * Read-only host review. Merely providing the claimed signature or a contract date cannot authorize
 * anything. Only an independently checked, currently authorized PQC proof can advance this status.
 * There is no signing, completion, payment decision, invoice, or dispatch operation.
 */
export async function reviewContractMilestoneReadiness(input: {
  readonly plan: PinnedPaymentTriggerPlan;
  readonly evidence: PinnedPaymentTriggerEvidence;
  readonly observed: readonly PaymentObservedDocument[];
  readonly procurement?: ProcurementLedger;
  readonly asOf: string;
  readonly proofs: readonly MilestoneApprovalProof[];
}, authority?: MilestoneApprovalAuthority) {
  const asOf = date.parse(input.asOf);
  const review = reviewPaymentTriggers(input.plan, input.evidence, input.observed, input.procurement);
  const known = new Set(review.rows.map((row) => row.id));
  const proofs = new Map<string, z.output<typeof exactProof>>();
  for (const proof of z.array(exactProof).max(60).parse(input.proofs)) {
    if (!known.has(proof.milestoneId) || proofs.has(proof.milestoneId) || proof.issuedOn > proof.validThrough) {
      throw new Error("Provide one approval proof with an ordered validity period per named milestone.");
    }
    proofs.set(proof.milestoneId, proof);
  }
  const rows = await Promise.all(review.rows.map(async (row) => {
    const outcome = (standing: Standing, approvedDigest?: string) => ({
      id: row.id, trigger: row.trigger, percentBasisPoints: row.percentBasisPoints, recordedStatus: row.status,
      standing, proofDigest: approvedDigest ?? null, invoiceCreated: false as const,
      milestoneMarkedComplete: false as const, payableDetermined: false as const,
    });
    if (row.documents.some(({ evidence }) => evidence && (evidence.receivedOn > asOf || (evidence.review && evidence.review.decisionOn > asOf)))) {
      return outcome("future_evidence");
    }
    if (row.status !== "accepted_evidence_recorded") return outcome("underlying_evidence_not_ready");
    const proof = proofs.get(row.id);
    if (!proof) return outcome("missing_proof");
    if (proof.issuedOn > asOf) return outcome("future_proof");
    if (row.documents.some(({ evidence }) => evidence?.review && evidence.review.decisionOn > proof.issuedOn)) return outcome("proof_predates_evidence");
    if (proof.validThrough < asOf) return outcome("expired_proof");
    const parsed = readSignatureEnvelope(proof.envelope);
    if (!parsed.ok || parsed.value.v !== 1 || !["ml-dsa-65", "ml-dsa-87"].includes(parsed.value.alg) ||
      parsed.value.signer.kind !== "person" || parsed.value.provider !== parsed.value.signer.provider ||
      (parsed.value.signer.keyId && parsed.value.signer.keyId !== parsed.value.keyId) ||
      !parsed.value.signedAt || !/^\d{4}-\d{2}-\d{2}T[^\s]+Z$/u.test(parsed.value.signedAt) ||
      !Number.isFinite(Date.parse(parsed.value.signedAt)) || new Date(parsed.value.signedAt).toISOString().slice(0, 10) !== proof.issuedOn ||
      !/^[A-Za-z0-9_-]+$/u.test(parsed.value.signature) || parsed.value.signature.length > 87_384) return outcome("unsupported_proof");
    const envelope = parsed.value;
    const binding = milestoneApprovalBinding(review, row, proof.issuedOn, proof.validThrough);
    const payload = canonicalBytes(binding);
    const matches = await matchBinding(payload, envelope.payloadDigest);
    if (matches === false) return outcome("wrong_payload");
    if (!matches || !authority) return outcome("proof_unverifiable");
    let standing: AuthorityStanding;
    try {
      standing = await authority.verifyApproval({ binding, payload, envelope, asOf });
    } catch {
      return outcome("proof_unverifiable");
    }
    if (standing === "revoked") return outcome("revoked_proof");
    if (standing !== "verified") return outcome("proof_unverifiable");
    return outcome("verified_evidence_ready_for_review", envelope.payloadDigest);
  }));
  return {
    format: "mutiny-milestone-readiness-review/v1" as const, asOf, scope: review.scope, sourceReviewReceiptId: review.receiptId, rows,
    limits: ["Readiness is evidence for a human review, never a payment decision, completed milestone or invoice.",
      "A trusted host must independently verify a supported post-quantum approval and current authority. No provider is configured by this function."],
  };
}
