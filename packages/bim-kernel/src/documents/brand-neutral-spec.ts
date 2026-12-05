// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import { COMPONENT_METRICS, componentConditionsSchema, reviewComponentRatings, type ComponentMetric,
  type PinnedComponentCatalog } from "./component-catalog";

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const document = z.strictObject({ id: label, revision: label, digest });
const source = document.extend({ sourceLine: label });
const offer = z.strictObject({
  format: z.literal("mutiny-private-component-offer/v1"), document, catalogDigest: digest, variantId: label,
  support: z.array(document).max(60),
  privateFields: z.strictObject({
    vendor: label.nullable(), manufacturer: label.nullable(), sku: label.nullable(), commercialReference: label.nullable(), notes: z.string().max(2_000).nullable(),
    quotedPrice: z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/u), minor: z.number().int().nonnegative() }).nullable(),
  }),
});
const requiredSchema = z.strictObject({ id: label, metric: z.enum(Object.keys(COMPONENT_METRICS) as ComponentMetric[]),
  conditions: componentConditionsSchema, requiredBounds: z.array(z.enum(["minimum", "typical", "maximum"])).min(1).max(3),
});
const mapping = z.strictObject({
  format: z.literal("mutiny-brand-neutral-mapping/v1"), offerDigest: digest,
  requirements: z.array(requiredSchema).min(1).max(20),
  confirmations: z.array(z.strictObject({ id: label, claimId: label, claimedSource: source, reviewSource: source })).min(1).max(20),
});
export type PrivateComponentOffer = z.input<typeof offer>;
export type BrandNeutralSpecMapping = z.input<typeof mapping>;
export type PinnedPrivateComponentOffer = { readonly offer: PrivateComponentOffer; readonly digest: string };
export type PinnedBrandNeutralSpecMapping = { readonly mapping: BrandNeutralSpecMapping; readonly digest: string };
const hash = (value: object) => payloadDigest(canonicalBytes(value));
export const privateComponentOfferDigest = (input: PrivateComponentOffer): string => hash(offer.parse(input));
export const brandNeutralMappingDigest = (input: BrandNeutralSpecMapping): string => hash(mapping.parse(input));
const documentKey = ({ id, revision, digest }: z.output<typeof document>) => JSON.stringify([id, revision, digest]);

function resolve(pinnedOffer: PinnedPrivateComponentOffer, catalog: PinnedComponentCatalog, pinnedMap: PinnedBrandNeutralSpecMapping) {
  const exactOffer = offer.parse(pinnedOffer.offer), exactMap = mapping.parse(pinnedMap.mapping);
  if (hash(exactOffer) !== pinnedOffer.digest || hash(exactMap) !== pinnedMap.digest || exactMap.offerDigest !== pinnedOffer.digest
    || catalog.digest !== exactOffer.catalogDigest) throw new Error("Use the exact retained offer, rating catalog and confirmed field mapping from the same revision.");
  const knownSources = new Set([exactOffer.document, ...exactOffer.support].map(documentKey));
  const byId = new Map(exactMap.confirmations.map((confirmation) => [confirmation.id, confirmation]));
  if (byId.size !== exactMap.confirmations.length || byId.size !== exactMap.requirements.length) {
    throw new Error("Every mandatory performance field needs a distinct confirmation.");
  }
  const seenIds = new Set<string>(), seenConditions = new Set<string>();
  const fields = exactMap.requirements.map((requirement) => {
    const confirmation = byId.get(requirement.id);
    if (!confirmation || seenIds.has(requirement.id) || new Set(requirement.requiredBounds).size !== requirement.requiredBounds.length) {
      throw new Error("Every mandatory performance field and bound needs a distinct confirmation.");
    }
    seenIds.add(requirement.id);
    const reviewed = reviewComponentRatings(catalog, { variantId: exactOffer.variantId, metrics: [requirement.metric],
      conditions: requirement.conditions, purpose: "design_comparison" });
    const field = reviewed.fields[0]!;
    const proof = field.evidence.find((evidence) => evidence.id === confirmation.claimId && evidence.basis !== "nameplate"
      && knownSources.has(documentKey(evidence.source)) && hash(evidence.source) === hash(confirmation.claimedSource));
    if (field.status !== "comparable" || !field.range || !proof || requirement.requiredBounds.some((key) => field.range?.[key] === null)) {
      throw new Error(`Required performance field ${requirement.metric} has no confirmed comparable value at the requested conditions and bounds.`);
    }
    const key = hash({ metric: requirement.metric, conditions: reviewed.conditions });
    if (seenConditions.has(key)) throw new Error("Name each comparable performance field and condition combination only once.");
    seenConditions.add(key);
    return {
      publicRow: { metric: requirement.metric, basis: proof.basis as "design" | "test", conditions: reviewed.conditions,
        range: { ...field.range }, requiredBounds: [...requirement.requiredBounds].sort() },
      family: reviewed.variant.family, sortKey: key,
      trace: { requirementId: requirement.id, claimId: proof.id, ratingReceiptId: reviewed.receiptId,
        claimedSource: proof.source, reviewSource: confirmation.reviewSource },
    };
  });
  return { exactOffer, fields: fields.sort((a, b) => a.sortKey < b.sortKey ? -1 : a.sortKey > b.sortKey ? 1 : 0) };
}

/** Project only allowed public enums and normalized measurements. Even the receipt hash excludes private fields. */
export function brandNeutralSpecification(pinnedOffer: PinnedPrivateComponentOffer, catalog: PinnedComponentCatalog, pinnedMap: PinnedBrandNeutralSpecMapping) {
  const { fields } = resolve(pinnedOffer, catalog, pinnedMap);
  const body = { format: "mutiny-brand-neutral-specification/v1" as const, family: fields[0]!.family, fields: fields.map((row) => row.publicRow),
    limits: ["Confirmed values at listed conditions only. This draft neither recommends a brand nor releases a specification."] };
  return { ...body, contentDigest: hash(body) };
}
export type BrandNeutralSpecification = ReturnType<typeof brandNeutralSpecification>;

/** Separate internal review surface. Do not copy its citations into shared sheets or an issued specification. */
export function reviewNeutralSpecMapping(pinnedOffer: PinnedPrivateComponentOffer, catalog: PinnedComponentCatalog, pinnedMap: PinnedBrandNeutralSpecMapping) {
  const { exactOffer, fields } = resolve(pinnedOffer, catalog, pinnedMap);
  const body = { format: "mutiny-private-spec-mapping-review/v1" as const, offer: exactOffer.document,
    offerDigest: pinnedOffer.digest, catalogDigest: catalog.digest, mappingDigest: pinnedMap.digest,
    fields: fields.map((row) => row.trace), private: true as const };
  return { ...body, receiptId: hash(body) };
}
export type NeutralSpecMappingReview = ReturnType<typeof reviewNeutralSpecMapping>;
