// SPDX-License-Identifier: Apache-2.0
import {
  audienceRuleSchema, audienceSchema, canonicalBytes, documentEvidenceSchema, payloadDigest,
  projectModelForAudience, resolveDocumentEvidence, SHA256_DIGEST_RE,
} from "@permitzip/bim-kernel";
import { drawings } from "@permitzip/bim-mcp-packs";
import { clarificationEvidenceReview } from "@permitzip/bim-script";
import { evidencePdfPageCount } from "@permitzip/bim-sheets";
import { z } from "zod";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";

const decode = new TextDecoder("utf-8", { fatal: true });
const sha = z.string().regex(SHA256_DIGEST_RE);
const id = z.string().trim().min(1).max(128);
const assetId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/;
const stages = ["filing", "query", "response", "revised_drawing"] as const;
const planSchema = z.strictObject({
  schema: z.literal("retained-clarification-plan/v1"),
  round: z.string().trim().min(1).max(128),
  questionId: id,
  decisionIds: z.array(id).max(12),
  modelDigest: sha,
  audience: audienceSchema,
  reviewedPreflightDigest: sha,
  stages: z.array(z.strictObject({ stage: z.enum(stages), recordId: id, anchor: documentEvidenceSchema })).length(stages.length),
});
const rulesSchema = z.array(audienceRuleSchema).max(100);

export class RetainedClarificationError extends Error {}

function fromJson<T>(schema: z.ZodType<T>, bytes: Uint8Array, description: string): T {
  try { return schema.parse(JSON.parse(decode.decode(bytes))); }
  catch { throw new RetainedClarificationError(`The selected ${description} is unreadable or has an unsupported shape.`); }
}

async function requiredFile(io: Pick<MutinyIo, "readFileIfExists">, path: string, label: string, limit: number): Promise<Uint8Array> {
  let bytes: Uint8Array | null;
  try { bytes = await io.readFileIfExists(path); }
  catch { bytes = null; }
  if (!bytes?.byteLength || bytes.byteLength > limit) throw new RetainedClarificationError(`The selected ${label} is missing, empty or too large.`);
  return bytes;
}

/**
 * Reopen a reviewed evidence plan on its exact saved model and explicit local
 * files. The out-of-band digest pins the plan, not an author or signature.
 * Existing audience preflight is required independently of the RFI addressee.
 */
export async function verifyRetainedClarification(
  io: Pick<MutinyIo, "readFileIfExists">,
  input: { readonly plan: string; readonly planDigest: string; readonly model: string; readonly rules: string; readonly files: readonly string[] },
) {
  const planBytes = await requiredFile(io, input.plan, "review plan", 64 * 1024);
  if (!SHA256_DIGEST_RE.test(input.planDigest) || payloadDigest(planBytes) !== input.planDigest) {
    throw new RetainedClarificationError("The plan bytes do not match the previously reviewed digest.");
  }
  const plan = fromJson(planSchema, planBytes, "review plan");
  if (new Set(plan.stages.map((s) => s.stage)).size !== stages.length) {
    throw new RetainedClarificationError("The review plan must select each of the four clarification stages once.");
  }

  const pins = new Map<string, string>();
  for (const { anchor } of plan.stages) {
    if (anchor.locator.kind !== "pdf_page" || anchor.locator.region || anchor.reading !== "direct"
        || !assetId.test(anchor.assetRef) || !SHA256_DIGEST_RE.test(anchor.digest)) {
      throw new RetainedClarificationError("Select saved direct whole-page PDF locators with SHA-256. Regions, pending OCR and other source kinds are not verified.");
    }
    const previous = pins.get(anchor.assetRef);
    if (previous && previous !== anchor.digest) throw new RetainedClarificationError("One retained asset cannot have two source digests.");
    pins.set(anchor.assetRef, anchor.digest);
  }
  const paths = new Map<string, string>();
  for (const entry of input.files) {
    const at = entry.indexOf("=");
    const ref = entry.slice(0, at), path = entry.slice(at + 1);
    if (at < 1 || !pins.has(ref) || !path || paths.has(ref)) {
      throw new RetainedClarificationError("Supply each retained asset explicitly once as asset=path, with no extras.");
    }
    paths.set(ref, path);
  }
  if (paths.size !== pins.size) throw new RetainedClarificationError("Supply every exact PDF selected in the plan.");

  const modelBytes = await requiredFile(io, input.model, "model snapshot", 64 * 1024 * 1024);
  if (payloadDigest(modelBytes) !== plan.modelDigest) throw new RetainedClarificationError("The model bytes do not match the saved snapshot in the reviewed plan.");
  const model = (() => {
    try { return projectModelForAudience(parseModelFile(decode.decode(modelBytes), "Saved model")); }
    catch { throw new RetainedClarificationError("The exact saved snapshot could not be opened."); }
  })();
  const review = (() => {
    try { return clarificationEvidenceReview(model, plan); }
    catch { throw new RetainedClarificationError("The exact saved snapshot does not contain the selected clarification round."); }
  })();
  if (review.stages.some((s) => s.status !== "direct_pin")) {
    throw new RetainedClarificationError("One or more stage selectors do not match an unambiguous direct pin on the saved question or its linked decision.");
  }
  const rules = fromJson(rulesSchema, await requiredFile(io, input.rules, "audience rules", 128 * 1024), "audience rules");

  const files: drawings.AudienceIssueFile[] = [];
  let total = 0;
  for (const [asset, sha256] of [...pins].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    const bytes = new Uint8Array(await requiredFile(io, paths.get(asset)!, "retained PDF", drawings.MAX_AUDIENCE_FILE_BYTES));
    total += bytes.byteLength;
    if (total > 60 * 1024 * 1024) throw new RetainedClarificationError("Review at most 60 MB of retained PDFs.");
    if (payloadDigest(bytes) !== sha256) throw new RetainedClarificationError("A retained PDF no longer has the exact bytes recorded as evidence.");
    files.push({ id: asset, kind: "pdf", sha256, bytes });
  }
  const preflight = await drawings.preflightAudiencePackage({ audience: plan.audience, rules, files });
  if (preflight.status !== "reviewable" || preflight.digest !== plan.reviewedPreflightDigest) {
    throw new RetainedClarificationError("The exact PDFs, audience or current policy do not match a reviewable prior audience receipt.");
  }

  const byAsset = new Map(files.map((file) => [file.id, file.bytes!]));
  const pageCounts = new Map<string, number>();
  for (const [asset, bytes] of byAsset) {
    try { pageCounts.set(asset, await evidencePdfPageCount(bytes)); }
    catch { throw new RetainedClarificationError("A retained PDF page tree could not be opened."); }
  }
  const verified = plan.stages.map(({ stage, recordId, anchor }) => {
    try {
      const exact = resolveDocumentEvidence(anchor, { assetRef: anchor.assetRef, bytes: byAsset.get(anchor.assetRef)!, kind: "pdf", pages: pageCounts.get(anchor.assetRef)! });
      if (exact.locator.kind !== "pdf_page") throw new Error("Not a PDF page.");
      return { stage, recordId, assetRef: exact.assetRef, digest: exact.digest, page: exact.locator.page };
    } catch { throw new RetainedClarificationError(`The retained PDF for the ${stage} stage does not contain the exact recorded page.`); }
  });
  const result = {
    schema: "retained-clarification-evidence/v1" as const,
    status: "verified_not_delivered" as const,
    scope: "saved_snapshot_exact_bytes_whole_pdf_pages_and_supported_audience_surfaces" as const,
    planDigest: input.planDigest,
    modelDigest: plan.modelDigest,
    modelId: model.modelId,
    modelRevision: review.modelRevision,
    questionId: review.question.id,
    questionVersion: review.question.version,
    audience: plan.audience,
    preflightDigest: preflight.digest,
    stages: verified,
    claims: review.claims.map(({ id: claimId, version, status }) => ({ id: claimId, version, status })),
    unavailableDecisionIds: review.unavailableDecisionIds,
    differences: review.differences,
    signatures: "not_checked" as const,
  };
  return { ...result, digest: payloadDigest(canonicalBytes(result)) };
}
