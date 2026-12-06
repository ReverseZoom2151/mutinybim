// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalBytes, CONTENT_DIGEST_RE, parseDigest, zoneBoundsOf, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";

const id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/);
const words = z.string().trim().min(1).max(120).refine((value) => !/\p{C}/u.test(value));
const digest = z.string().regex(CONTENT_DIGEST_RE);
const ROLES = ["supply", "design", "install", "verify"] as const;
const requestSchema = z.strictObject({
  schema: z.literal("interface-responsibility-selection/v1"),
  modelId: id,
  zoneId: id,
  interfaceId: id,
  relatedIds: z.array(id).max(24),
  parties: z.array(z.strictObject({ id, label: words })).min(2).max(24),
  roles: z.array(z.strictObject({ role: z.enum(ROLES), candidates: z.array(id).max(24),
    nomination: z.strictObject({ partyId: id, sourceId: id }).optional() })).max(ROLES.length),
  deliverables: z.array(z.strictObject({ id, label: words, sourceDigest: digest.optional() })).max(24),
});

export class InterfaceReviewError extends Error {}

const duplicates = (ids: readonly string[]) => new Set(ids).size !== ids.length;
const hash = (bytes: Uint8Array, alg = "sha512") => `${alg}:${createHash(alg).update(bytes).digest("hex")}`;

/** Local evidence review of named responsibilities, not a way to assign or authorize a party. */
export async function inspectInterfaceResponsibility(
  model: ModelState,
  raw: unknown,
  readSource: ReadonlyMap<string, () => Promise<Uint8Array | null>>,
  reviewedDigest?: string,
) {
  const parsed = requestSchema.safeParse(raw);
  if (!parsed.success) throw new InterfaceReviewError("Choose a complete supported interface responsibility selection.");
  const selection = parsed.data;
  const parties = new Map(selection.parties.map((row) => [row.id, row.label]));
  const sources = new Set(selection.deliverables.map((row) => row.id));
  if (duplicates(selection.relatedIds) || parties.size !== selection.parties.length || sources.size !== selection.deliverables.length ||
      duplicates(selection.roles.map((row) => row.role)) || selection.roles.some(({ candidates, nomination }) =>
        duplicates(candidates) || candidates.some((id) => !parties.has(id)) || (nomination !== undefined &&
          (!candidates.includes(nomination.partyId) || !sources.has(nomination.sourceId))))) {
    throw new InterfaceReviewError("Use distinct records and identify every nominated party and its declared source.");
  }
  if ([...readSource.keys()].some((key) => !sources.has(key))) throw new InterfaceReviewError("Supply only sources listed in this interface review.");
  const recordedDigest = reviewedDigest === undefined ? null : parseDigest(reviewedDigest);
  if (reviewedDigest !== undefined && (!recordedDigest || !CONTENT_DIGEST_RE.test(reviewedDigest))) {
    throw new InterfaceReviewError("Use the exact supported digest the reviewer kept separately.");
  }
  if (model.modelId !== selection.modelId) throw new InterfaceReviewError("This saved model does not match the reviewed interface model.");
  const element = (id: string): BimElement | undefined => {
    const record = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
    return record?.id === id ? record : undefined;
  };
  const zone = element(selection.zoneId), boundary = element(selection.interfaceId);
  if (zone?.kind !== "zone" || !boundary || boundary.id === zone.id) throw new InterfaceReviewError("Choose an existing native zone and separate interface record.");
  const bounds = zoneBoundsOf(zone);
  if (bounds.kind === "unknown") throw new InterfaceReviewError("This native zone's bounds cannot be read by this release.");
  const zoneRefs = bounds.kind === "outline" ? [bounds.levelId] : bounds.kind === "spaces" ? bounds.spaceIds : [bounds.hostId];
  const boundaryRefs = boundary.kind === "opening" ? [boundary.hostId] : boundary.kind === "question" ? boundary.anchor.elementIds : [];
  const dependencies = [...new Set([zone.id, boundary.id, ...zoneRefs, ...boundaryRefs, ...selection.relatedIds])].sort();
  if (dependencies.length > 256) throw new InterfaceReviewError("Choose a smaller native zone or interface scope for one review.");
  const records = dependencies.map((id) => {
    const record = element(id);
    if (!record) throw new InterfaceReviewError("A native dependency is absent from the saved model. Recheck the selected interface and source.");
    return { id, kind: record.kind, digest: hash(canonicalBytes(record)) };
  });
  // Do not bind the whole head revision. Unrelated model work does not stale the exact interface review.
  const basisDigest = hash(canonicalBytes({ selection, records }), recordedDigest?.alg);
  const review = reviewedDigest === undefined ? "not_reviewed" : basisDigest === reviewedDigest ? "matches_review" : "review_stale";
  const deliverables = [];
  for (const { id, label, sourceDigest } of selection.deliverables) {
    const read = readSource.get(id);
    const alg = sourceDigest === undefined ? undefined : parseDigest(sourceDigest)?.alg;
    const bytes = alg && read ? await read() : null;
    const state = !alg ? "missing" : !bytes ? "not_supplied" : bytes.byteLength === 0 || bytes.byteLength > 32 * 1024 * 1024 ||
      hash(bytes, alg) !== sourceDigest ? "different_bytes" : "exact_bytes";
    deliverables.push({ id, label, sourceDigest: sourceDigest ?? null, state });
  }
  const roles = ROLES.map((role) => {
    const row = selection.roles.find((row) => row.role === role);
    const candidates = (row?.candidates ?? []).map((id) => ({ id, label: parties.get(id)! }));
    const source = deliverables.find((source) => source.id === row?.nomination?.sourceId);
    const matches = review === "matches_review" && source?.state === "exact_bytes";
    return { role, candidates, nomination: row?.nomination ?? null,
      standing: !row?.nomination ? "unresolved" : matches ? "matches_reviewed_nomination" : "needs_review",
      reviewedParty: matches ? candidates.find(({ id }) => id === row?.nomination?.partyId) ?? null : null };
  });
  return { schema: "interface-responsibility-review/v1", modelId: model.modelId, revision: model.revision,
    zone: { id: zone.id, name: zone.name }, interface: { id: boundary.id, kind: boundary.kind }, records,
    basisDigest, review, roles, deliverables };
}
