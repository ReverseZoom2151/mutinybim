// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { elementsOfKind } from "../store";
import { takeoffWithContributors } from "../qto/takeoff";
import type { ModelState } from "../types";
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

class UnresolvedRating extends Error {
  constructor(readonly metric: ComponentMetric) {
    super(`Required performance field ${metric} has no confirmed comparable value at the requested conditions and bounds.`);
  }
}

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
      throw new UnresolvedRating(requirement.metric);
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

/** Keep the audience declaration and native binding separate from the public spec. */
const substitutionSchema = z.strictObject({
  format: z.literal("mutiny-supplier-substitution/v1"),
  audience: z.strictObject({ kind: z.literal("project_internal"), projectId: label, teamId: label }),
  model: z.strictObject({ id: label, revision: z.number().int().nonnegative() }),
  type: z.strictObject({ id: label, version: z.number().int().nonnegative() }),
  placements: z.array(z.strictObject({ id: label, version: z.number().int().nonnegative() })).min(1).max(500),
  baselineSpecDigest: digest,
});
export type SupplierSubstitutionScope = z.input<typeof substitutionSchema>;
export type PinnedSupplierSubstitutionScope = { readonly scope: SupplierSubstitutionScope; readonly digest: string };
export type PinnedSpecInputs = { readonly offer: PinnedPrivateComponentOffer; readonly catalog: PinnedComponentCatalog; readonly mapping: PinnedBrandNeutralSpecMapping };

export function supplierSubstitutionScopeDigest(input: SupplierSubstitutionScope): string {
  return hash(substitutionSchema.parse(input));
}

/**
 * Compare independently reviewed performance on an exact saved native type and its placed count.
 * This local report is not an approval or a publication operation. The caller must be allowed to
 * supply the private inputs. Audience is an exact declared scope, not an access grant.
 */
export function reviewSupplierSubstitution(model: ModelState, baseline: PinnedSpecInputs, candidate: PinnedSpecInputs, input: PinnedSupplierSubstitutionScope) {
  const scope = substitutionSchema.parse(input.scope);
  if (hash(scope) !== input.digest) throw new Error("The substitution scope no longer matches its retained pin.");
  if (scope.model.id !== model.modelId || scope.model.revision !== model.revision) {
    throw new Error("Review the substitution against the exact saved model revision.");
  }
  const type = model.elements[scope.type.id];
  if (!type || type.kind !== "part_type" || ("deleted" in type && type.deleted === true) || type.version !== scope.type.version) {
    throw new Error("The exact saved native part type is not available.");
  }
  const placed = elementsOfKind(model.elements, "part").filter((part) => part.typeId === type.id && !part.planned && !("deleted" in part && part.deleted === true));
  const expected = new Map(scope.placements.map(({ id, version }) => [id, version]));
  if (expected.size !== scope.placements.length || placed.length !== expected.size || placed.some((part) => expected.get(part.id) !== part.version)) {
    throw new Error("Retain every exact placed instance of the reviewed part type once. Planned placements are excluded.");
  }
  const counted = new Set(takeoffWithContributors(model.elements)
    .filter((line) => line.measure.kind === "count")
    .flatMap((line) => line.contributors.filter((row) => row.value === 1 && expected.has(row.elementId)).map((row) => row.elementId)));
  if (counted.size !== placed.length) throw new Error("The exact native count was not available.");
  const required = brandNeutralSpecification(baseline.offer, baseline.catalog, baseline.mapping);
  if (required.contentDigest !== scope.baselineSpecDigest) {
    throw new Error("The retained baseline requirement does not match the reviewed native scope.");
  }
  let proposed: BrandNeutralSpecification | null = null;
  let unsupportedMetric: ComponentMetric | null = null;
  try {
    proposed = brandNeutralSpecification(candidate.offer, candidate.catalog, candidate.mapping);
  } catch (error) {
    if (!(error instanceof UnresolvedRating)) throw error;
    unsupportedMetric = error.metric;
  }
  const exactField = (field: BrandNeutralSpecification["fields"][number]) => hash({ metric: field.metric, conditions: field.conditions });
  const comparable = new Map(proposed?.fields.map((row) => [exactField(row), row]));
  const checks = required.fields.map((field) => {
    const row = comparable.get(exactField(field));
    const status = !row || row.range.unit !== field.range.unit || row.basis !== field.basis || proposed?.family !== required.family
      ? "unresolved" as const
      : field.requiredBounds.some((key) => row.range[key] === null) ? "unresolved" as const
      : field.requiredBounds.some((key) => row.range[key] !== field.range[key]) ? "different_ratings" as const : "same_reviewed_ratings" as const;
    return { metric: field.metric, conditions: field.conditions, status };
  });
  const result = {
    format: "mutiny-supplier-substitution-review/v1" as const,
    audience: scope.audience, model: scope.model, type: scope.type,
    count: { value: counted.size, unit: "each" as const, contributors: [...counted].sort() },
    scopeDigest: input.digest, baselineSpecDigest: required.contentDigest, candidateSpecDigest: proposed?.contentDigest ?? null,
    unsupportedMetric, checks,
    standing: checks.some((row) => row.status === "unresolved") ? "unresolved" as const
      : checks.some((row) => row.status === "different_ratings") ? "different_ratings" as const : "same_reviewed_ratings" as const,
    limitations: ["For the named internal project team. No disclosure rights are granted by this report.",
      "Matching the reviewed fields does not establish fit, system performance, contract equivalence, or approval."],
  };
  // Keep the private inputs in the hash of the internal receipt only. Never return their pins on the public spec.
  return { ...result, receiptId: hash({ result,
    baseline: [baseline.offer.digest, baseline.catalog.digest, baseline.mapping.digest],
    candidate: [candidate.offer.digest, candidate.catalog.digest, candidate.mapping.digest],
  }) };
}
export type SupplierSubstitutionReview = ReturnType<typeof reviewSupplierSubstitution>;
