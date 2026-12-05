// SPDX-License-Identifier: Apache-2.0
import { brandNeutralMappingDigest, brandNeutralSpecification, privateComponentOfferDigest, reviewNeutralSpecMapping,
  type BrandNeutralSpecMapping, type PrivateComponentOffer } from "../src/documents/brand-neutral-spec";
import { componentCatalogDigest, type ComponentCatalog } from "../src/documents/component-catalog";

const offerDoc = { id: "private-offer-id", revision: "commercial-revision", digest: "sha256:" + "1".repeat(64) };
const claimedSource = { id: "private-support-id", revision: "private-model-revision", digest: "sha256:" + "2".repeat(64), sourceLine: "Datasheet#hidden-row" };
const reviewSource = { id: "private-review-id", revision: "02", digest: "sha256:" + "3".repeat(64), sourceLine: "Private#20" };
const conditions = { mode: "heating", ambient: { value: 7, unit: "degC" }, inletTemperature: null, pressure: null } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "private-catalog", revision: "01", variants: [
  { id: "private-variant", componentId: "private-supplier-id", modelVariant: "private-model-name", family: "heat_provider", ratings: [
    { id: "private-claim-id", source: claimedSource, metric: "heating_output", basis: "test", conditions,
      range: { unit: "kW", minimum: 8, typical: null, maximum: 10 } },
    { id: "private-nameplate-id", source: claimedSource, metric: "heating_output", basis: "nameplate", conditions,
      range: { unit: "kW", minimum: 11, typical: null, maximum: 14 } },
  ] },
] };
const catalogPin = { catalog, digest: componentCatalogDigest(catalog) };
const offer: PrivateComponentOffer = {
  format: "mutiny-private-component-offer/v1", document: offerDoc, catalogDigest: catalogPin.digest, variantId: "private-variant",
  support: [{ id: claimedSource.id, revision: claimedSource.revision, digest: claimedSource.digest }],
  privateFields: { vendor: "DoNotExposeVendor", manufacturer: "DoNotExposeMaker", sku: "DoNotExposeStockCode",
    commercialReference: "DoNotExposeQuote", notes: "DoNotExposeNote", quotedPrice: { currency: "USD", minor: 11887312 } },
};
const offerPin = { offer, digest: privateComponentOfferDigest(offer) };
const mapping: BrandNeutralSpecMapping = {
  format: "mutiny-brand-neutral-mapping/v1", offerDigest: offerPin.digest,
  requirements: [{ id: "private-required-row", conditions, metric: "heating_output", requiredBounds: ["minimum", "maximum"] }],
  confirmations: [{ id: "private-required-row", claimId: "private-claim-id", claimedSource, reviewSource }],
};
const pinMapping = (input: BrandNeutralSpecMapping) => ({ mapping: input, digest: brandNeutralMappingDigest(input) });

test("projects exact physical bounds without any source values or their receipts", () => {
  const out = brandNeutralSpecification(offerPin, catalogPin, pinMapping(mapping));
  expect(out).toMatchObject({ family: "heat_provider", fields: [{ metric: "heating_output", basis: "test",
    conditions: { mode: "heating", ambientK: 280.15 }, range: { unit: "kW", minimum: 8, typical: null, maximum: 10 } }] });
  const json = JSON.stringify(out);
  for (const secret of ["DoNotExpose", "11887312", "private-", "commercial-revision", "Datasheet#", offerDoc.digest, reviewSource.digest, catalogPin.digest, offerPin.digest]) {
    expect(json).not.toContain(secret);
  }
  const internal = reviewNeutralSpecMapping(offerPin, catalogPin, pinMapping(mapping));
  expect(internal).toMatchObject({ private: true, offer: offerDoc, fields: [{ claimId: "private-claim-id", claimedSource, reviewSource }] });
  expect(internal.receiptId).not.toBe(out.contentDigest);
});

test("private metadata and internal review changes do not alter any public byte", () => {
  const otherOffer: PrivateComponentOffer = { ...offer, document: { ...offerDoc, id: "new-commercial-id" },
    privateFields: { ...offer.privateFields, vendor: "another supplier", quotedPrice: { currency: "RON", minor: 99031 } } };
  const otherOfferPin = { offer: otherOffer, digest: privateComponentOfferDigest(otherOffer) };
  const otherMap = { ...mapping, offerDigest: otherOfferPin.digest,
    confirmations: [{ ...mapping.confirmations[0]!, reviewSource: { ...reviewSource, sourceLine: "Private#22" } }] };
  expect(brandNeutralSpecification(otherOfferPin, catalogPin, pinMapping(otherMap))).toEqual(brandNeutralSpecification(offerPin, catalogPin, pinMapping(mapping)));
  expect(reviewNeutralSpecMapping(otherOfferPin, catalogPin, pinMapping(otherMap)).receiptId)
    .not.toBe(reviewNeutralSpecMapping(offerPin, catalogPin, pinMapping(mapping)).receiptId);
});

test("refuses a required unconfirmed bound, incorrect conditions, nameplate and wrong citation", () => {
  const changedBounds = structuredClone(mapping);
  changedBounds.requirements[0]!.requiredBounds = ["typical"];
  const wrongConditions = structuredClone(mapping);
  wrongConditions.requirements[0]!.conditions.ambient = { value: 8, unit: "degC" };
  const nameplate = structuredClone(mapping);
  nameplate.confirmations[0]!.claimId = "private-nameplate-id";
  const wrongCitation = structuredClone(mapping);
  wrongCitation.confirmations[0]!.claimedSource.sourceLine = "Datasheet#wrong";
  for (const invalid of [changedBounds, wrongConditions, nameplate, wrongCitation]) {
    expect(() => brandNeutralSpecification(offerPin, catalogPin, pinMapping(invalid))).toThrow(/no confirmed comparable value/u);
  }
});

test("substitution of an unretained catalog or a changed private offer fails closed", () => {
  expect(() => brandNeutralSpecification({ ...offerPin, offer: { ...offer, support: [] } }, catalogPin, pinMapping(mapping))).toThrow(/exact retained/u);
  expect(() => brandNeutralSpecification(offerPin, { ...catalogPin, digest: offerDoc.digest }, pinMapping(mapping))).toThrow(/exact retained/u);
  const noSupport = { offer: { ...offer, support: [] }, digest: privateComponentOfferDigest({ ...offer, support: [] }) };
  expect(() => brandNeutralSpecification(noSupport, catalogPin, pinMapping({ ...mapping, offerDigest: noSupport.digest }))).toThrow(/no confirmed comparable value/u);
});
