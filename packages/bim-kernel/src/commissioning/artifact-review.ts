// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { PROVIDER_ID } from "../authorship/author";
import { canonicalBytes, parseDigest, sha256HexOf } from "../authorship/canonical";
import { readSignatureEnvelope } from "../authorship/envelope";
import type { SignatureEnvelope } from "../authorship/types";
import { CONTENT_DIGEST_RE } from "../graph/document-evidence";
import type { ModelState } from "../types";
import { buildCommissioningHandover, type CommissioningEvidence, type CommissioningPlan, type CommissioningSystemReport } from "./handover";

type Installation = NonNullable<CommissioningEvidence["installations"]>[number];
type Receipt = Installation | NonNullable<CommissioningEvidence["tests"]>[number] | NonNullable<CommissioningEvidence["manuals"]>[number];
type Source = Receipt["source"];
type ArtifactStanding = "matched" | "source_unavailable" | "wrong_bytes" | "digest_unavailable";
const date = z.iso.date();
const proofSchema = z.strictObject({ systemId: z.string().min(1).max(160), issuedOn: date, validThrough: date, envelope: z.unknown() });
type Proof = z.infer<typeof proofSchema>;
type ReviewStanding = "underlying_evidence_not_ready" | "missing_proof" | "future_proof" | "expired_proof" | "proof_predates_evidence"
  | "unsupported_proof" | "wrong_payload" | "proof_unverifiable" | "revoked_proof" | "exact_evidence_review_verified";

export interface CommissioningArtifactReviewInput {
  /** Resolved by the trusted host from one full saved revision, never an agent slice. */
  readonly model: Pick<ModelState, "modelId" | "revision" | "elements">;
  readonly plan: CommissioningPlan;
  readonly evidence: CommissioningEvidence;
  readonly asOf: string;
}

export interface CommissioningArtifactStore {
  /** Reopens the exact project asset/version under existing caller access. These keys are never filesystem paths. */
  reopen(ref: { readonly sourceId: string; readonly version: string }): Promise<Uint8Array | null>;
}

type ApprovalStanding = "verified" | "revoked" | "invalid" | "unavailable";
export interface CommissioningApprovalAuthority {
  /** Verify the actual provider signature and current authority for this exact model, system and approval purpose. */
  verify(args: { readonly binding: CommissioningApprovalBinding; readonly payload: Uint8Array;
    readonly envelope: SignatureEnvelope; readonly asOf: string }): Promise<ApprovalStanding>;
}

const sourceDigest = (source: Source) => source.digest ?? `sha256:${source.sha256}`;
const receiptPin = (receipt: Receipt) => `sha256:${sha256HexOf(canonicalBytes(receipt))}`;

async function matches(bytes: Uint8Array, value: string): Promise<boolean | null> {
  const parsed = CONTENT_DIGEST_RE.test(value) ? parseDigest(value) : null;
  if (!parsed) return false;
  if (parsed.alg === "sha256") return parsed.hex === sha256HexOf(bytes);
  if (!globalThis.crypto?.subtle) return null;
  try {
    const hash = new Uint8Array(await globalThis.crypto.subtle.digest(parsed.alg === "sha384" ? "SHA-384" : "SHA-512", Uint8Array.from(bytes).buffer));
    return parsed.hex === Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
  } catch {
    return null;
  }
}

const maxArtifactBytes = 32 * 1024 * 1024;
const maxBatchBytes = 256 * 1024 * 1024;
const sourceKey = ({ sourceId, version }: Source) => JSON.stringify([sourceId, version]);
const receiptsOf = (system: CommissioningSystemReport) => [...system.components, ...system.tests, ...system.manuals]
  .flatMap((row) => row.current ? [row.current] : []);
const byId = <T>(access: (item: T) => string) => (a: T, b: T) => access(a) < access(b) ? -1 : access(a) > access(b) ? 1 : 0;

function covered(system: CommissioningSystemReport): boolean {
  return system.scopeStatus !== "scope-unavailable" && !system.unreadAnchors.length && !system.unlistedNativeMembers.length
    && system.tests.length > 0
    && system.components.every(({ state, componentPin, current }) => state === "recorded" && !!componentPin && current?.componentPin === componentPin)
    && system.tests.every(({ state, current }) => state === "recorded-pass" && !!current?.installationPins)
    && system.manuals.every(({ state, current }) => state === "recorded" && !!current?.installationPin);
}

function basisOf(modelId: string, planId: string, system: CommissioningSystemReport) {
  return {
    modelId, planId, systemId: system.id, systemLabel: system.label, target: system.target,
    components: system.components.map(({ elementId, discipline, componentPin, currentInstallationPin }) =>
      ({ elementId, discipline, componentPin, currentInstallationPin })).sort(byId(({ elementId }) => elementId)),
    tests: system.tests.map(({ id, label, discipline, componentIds, current }) =>
      ({ id, label, discipline, componentIds: [...componentIds].sort(), receipt: current ? receiptPin(current) : null })).sort(byId(({ id }) => id)),
    manuals: system.manuals.map(({ id, label, discipline, componentId, purpose, current }) =>
      ({ id, label, discipline, componentId, purpose, receipt: current ? receiptPin(current) : null })).sort(byId(({ id }) => id)),
  };
}

type Basis = ReturnType<typeof basisOf>;
export interface CommissioningApprovalBinding {
  readonly format: "mutiny-commissioning-approval/v1";
  readonly purpose: "review_evidence_only";
  readonly basis: Basis;
  readonly issuedOn: string;
  readonly validThrough: string;
}

export function commissioningApprovalBinding(basis: Basis, issuedOn: string, validThrough: string): CommissioningApprovalBinding {
  if (date.parse(issuedOn) > date.parse(validThrough)) throw new Error("Commissioning approval dates are out of order.");
  return { format: "mutiny-commissioning-approval/v1", purpose: "review_evidence_only", basis, issuedOn, validThrough };
}

/** Rebuild and reopen the saved documentary basis. This prepares review evidence, not an acceptance decision. */
export async function prepareCommissioningApproval(input: CommissioningArtifactReviewInput, store: CommissioningArtifactStore) {
  const asOf = date.parse(input.asOf);
  const review = buildCommissioningHandover(input.model, input.plan, input.evidence);
  const sources = new Map<string, { source: Source; digests: Set<string> }>();
  for (const receipt of review.systems.flatMap(receiptsOf)) {
    const key = sourceKey(receipt.source);
    const previous = sources.get(key);
    if (previous) previous.digests.add(sourceDigest(receipt.source));
    else sources.set(key, { source: receipt.source, digests: new Set([sourceDigest(receipt.source)]) });
  }
  if (sources.size > 256) throw new Error("Review one commissioning evidence package with at most 256 source files.");
  let total = 0;
  const reopened = new Map<string, Map<string, ArtifactStanding>>();
  for (const [key, { source, digests }] of sources) {
    const statuses = new Map<string, ArtifactStanding>();
    let bytes: Uint8Array | null = null;
    try { bytes = await store.reopen({ sourceId: source.sourceId, version: source.version }); } catch { /* Denied or unavailable. */ }
    if (bytes) total += bytes.byteLength;
    if (total > maxBatchBytes) throw new Error("Review a smaller commissioning evidence package.");
    for (const digest of digests) {
      const read = bytes?.byteLength && bytes.byteLength <= maxArtifactBytes ? await matches(bytes, digest) : undefined;
      statuses.set(digest, read === undefined ? "source_unavailable" : read === null ? "digest_unavailable" : read ? "matched" : "wrong_bytes");
    }
    reopened.set(key, statuses);
  }
  const systems = review.systems.map((system) => {
    const receipts = receiptsOf(system);
    const artifacts = receipts.map((receipt) => {
      const digest = sourceDigest(receipt.source);
      return { receiptId: receipt.id, sourceId: receipt.source.sourceId, version: receipt.source.version, digest,
        standing: reopened.get(sourceKey(receipt.source))?.get(digest) ?? "source_unavailable" };
    }).sort(byId(({ receiptId }) => receiptId));
    const latestEvidence = receipts.map(({ source }) => source.date).sort().at(-1) ?? null;
    const standing = !covered(system) ? "incomplete_scope_or_requirements" as const : latestEvidence && latestEvidence > asOf ? "future_evidence" as const
      : artifacts.some(({ standing }) => standing !== "matched") ? "artifacts_unverified" as const : "exact_artifacts_ready" as const;
    return { systemId: system.id, standing, artifacts, latestEvidence,
      basis: standing === "exact_artifacts_ready" ? basisOf(review.modelId, review.planId, system) : null };
  });
  return { asOf, modelId: review.modelId, revision: review.modelRevision, systems };
}

function usableEnvelope(input: unknown, issuedOn: string): SignatureEnvelope | null {
  const read = readSignatureEnvelope(input);
  if (!read.ok) return null;
  const env = read.value;
  const size = env.alg === "ml-dsa-87" ? 6_170 : env.alg === "ml-dsa-65" ? 4_412 : 0;
  if (env.v !== 1 || !size || env.signature.length !== size || !/^[A-Za-z0-9_-]+$/u.test(env.signature)
    || !CONTENT_DIGEST_RE.test(env.payloadDigest) || !PROVIDER_ID.test(env.provider) || env.provider.length > 64
    || env.signer.kind !== "person" || env.signer.onBehalfOf || env.provider !== env.signer.provider
    || env.keyId.length > 512 || (env.signer.keyId && env.signer.keyId !== env.keyId) || env.certChain || env.extensions
    || !env.signedAt || !/^\d{4}-\d{2}-\d{2}T[^\s]+Z$/u.test(env.signedAt) || !Number.isFinite(Date.parse(env.signedAt))
    || new Date(env.signedAt).toISOString().slice(0, 10) !== issuedOn) return null;
  return env;
}

/** Independently verify a supported, scoped, currently authorized envelope. Never publishes or accepts a system. */
export async function reviewCommissioningApproval(input: CommissioningArtifactReviewInput, proofs: readonly Proof[],
  store: CommissioningArtifactStore, authority?: CommissioningApprovalAuthority) {
  const prepared = await prepareCommissioningApproval(input, store);
  const known = new Set(prepared.systems.map(({ systemId }) => systemId));
  const bySystem = new Map<string, Proof>();
  for (const proof of z.array(proofSchema).max(100).parse(proofs)) {
    if (!known.has(proof.systemId) || bySystem.has(proof.systemId) || proof.issuedOn > proof.validThrough) throw new Error("Provide one ordered approval proof per named system.");
    bySystem.set(proof.systemId, proof);
  }
  const systems = await Promise.all(prepared.systems.map(async ({ systemId, basis, standing, latestEvidence, artifacts }) => {
    const outcome = (reviewStanding: ReviewStanding, proofDigest: string | null = null) =>
      ({ systemId, artifactStanding: standing, artifacts, reviewStanding, proofDigest });
    if (!basis) return outcome("underlying_evidence_not_ready");
    const proof = bySystem.get(systemId);
    if (!proof) return outcome("missing_proof");
    if (prepared.asOf < proof.issuedOn) return outcome("future_proof");
    if (proof.validThrough < prepared.asOf) return outcome("expired_proof");
    if (latestEvidence && latestEvidence > proof.issuedOn) return outcome("proof_predates_evidence");
    const env = usableEnvelope(proof.envelope, proof.issuedOn);
    if (!env) return outcome("unsupported_proof");
    const binding = commissioningApprovalBinding(basis, proof.issuedOn, proof.validThrough);
    const payload = canonicalBytes(binding);
    const same = await matches(payload, env.payloadDigest);
    if (same === false) return outcome("wrong_payload");
    if (!same || !authority) return outcome("proof_unverifiable");
    let result: ApprovalStanding;
    try { result = await authority.verify({ binding, payload, envelope: env, asOf: prepared.asOf }); }
    catch { return outcome("proof_unverifiable"); }
    return result === "verified" ? outcome("exact_evidence_review_verified", env.payloadDigest)
      : outcome(result === "revoked" ? "revoked_proof" : "proof_unverifiable");
  }));
  return { format: "mutiny-commissioning-approval-review/v1" as const, modelId: prepared.modelId, revision: prepared.revision, asOf: prepared.asOf,
    standingOnly: true as const, systems };
}
