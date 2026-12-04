// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { SIGNOFF_GENESIS, signoffFields, signoffRecordHash, type SignoffRecord } from "./signoff-chain";

const identifier = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/);
const line = (limit: number) => z.string().trim().min(1).max(limit).refine((s) => !/\p{Cc}/u.test(s), "Use one printable line.");
const sha = z.string().regex(/^sha256:[a-f0-9]{64}$/);
export const MAX_ORIGINAL_PROOF_BYTES = 20 * 1024 * 1024;
const filePin = z.object({ digest: sha, bytes: z.number().int().min(1).max(MAX_ORIGINAL_PROOF_BYTES) }).strict();
export const originalVerificationScopeSchema = z.object({
  projectId: identifier, modelId: identifier, documentId: identifier, revision: identifier, discipline: identifier,
  scope: line(250), original: filePin,
}).strict();

export type OriginalVerificationScope = z.infer<typeof originalVerificationScopeSchema>;
export const independentReviewReportSchema = z.object({
  schema: z.literal("independent-review-report/v1"),
  originalReceipt: sha,
  authorRecordHash: z.string().regex(/^[a-f0-9]{64}$/),
  selectedVerifier: identifier,
  report: filePin,
}).strict();
export type IndependentReviewReport = z.infer<typeof independentReviewReportSchema>;

export function originalVerificationPlan(input: OriginalVerificationScope) {
  const declaration = originalVerificationScopeSchema.parse(input);
  const manifest = { schema: "original-verification/v1" as const, ...declaration };
  return { manifest, digest: payloadDigest(canonicalBytes(manifest)), standing: "unverified_plan" as const,
    sequence: ["author_signature", "review_report", "independent_verifier_signature"] as const };
}

type Plan = ReturnType<typeof originalVerificationPlan>;
type DraftRecord = Omit<SignoffRecord, "recordHash" | "signatureEnvelope">;

function append(data: DraftRecord): SignoffRecord {
  return { ...data, recordHash: signoffRecordHash(data.prevHash, signoffFields(data)) };
}

export function originalAuthorRecord(plan: Plan, actor: string): SignoffRecord {
  const { projectId, modelId, documentId, discipline, scope, revision, original } = plan.manifest;
  return append({ seq: 1, projectId, baseModelId: modelId, subjectId: documentId, actorUserId: identifier.parse(actor),
    recordKind: "exact_original_authored", prevHash: SIGNOFF_GENESIS,
    payload: { role: "author", originalReceipt: plan.digest, revision, discipline, scope,
      originalDigest: original.digest, originalBytes: original.bytes } });
}

export function originalVerifierRecord(plan: Plan, author: SignoffRecord, input: IndependentReviewReport, actor: string): SignoffRecord {
  const report = independentReviewReportSchema.parse(input);
  if (actor === author.actorUserId || actor !== report.selectedVerifier) throw new Error("The selected verifier must be a different person from the original author.");
  if (report.originalReceipt !== plan.digest || report.authorRecordHash !== author.recordHash) throw new Error("The report belongs to a different original or author review.");
  const { projectId, modelId, documentId, discipline, scope, revision } = plan.manifest;
  return append({ seq: 2, projectId, baseModelId: modelId, subjectId: documentId, actorUserId: identifier.parse(actor),
    recordKind: "exact_original_independently_reviewed", prevHash: author.recordHash,
    payload: { role: "independent_verifier", originalReceipt: plan.digest, originalAuthorRecord: author.recordHash,
      revision, discipline, scope, reviewReportReceipt: payloadDigest(canonicalBytes(report)), reportDigest: report.report.digest, reportBytes: report.report.bytes } });
}
