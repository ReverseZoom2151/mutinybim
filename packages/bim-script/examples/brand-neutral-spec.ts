// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, type BrandNeutralSpecMapping, type ComponentCatalog, type PrivateComponentOffer } from "@permitzip/bim-script";

const offerDoc = { id: "private-synthetic-offer", revision: "01", digest: "sha256:" + "1".repeat(64) };
const source = { ...offerDoc, sourceLine: "Example!6" };
const conditions = { mode: "heating", ambient: { value: 7, unit: "degC" }, inletTemperature: null, pressure: null } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "synthetic-catalog", revision: "01", variants: [
  { id: "sample-variant", componentId: "private-order-id", modelVariant: "private-catalog-variant", family: "heat_provider", ratings: [
    { id: "confirmed-output", source, metric: "heating_output", basis: "test", conditions,
      range: { unit: "kW", minimum: 8, typical: 9, maximum: 10 } },
  ] },
] };

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // Synthetic citations. Use retained pins and confirmed field mappings on an actual project.
    const catalogPin = { catalog, digest: documents.componentCatalogDigest(catalog) };
    const offer: PrivateComponentOffer = { format: "mutiny-private-component-offer/v1", document: offerDoc,
      catalogDigest: catalogPin.digest, variantId: "sample-variant", support: [],
      privateFields: { vendor: "Example Private Vendor", manufacturer: null, sku: "PRIVATE-STOCK-44", commercialReference: null,
        notes: "Internal example note", quotedPrice: { currency: "USD", minor: 12345678 } } };
    const offerPin = { offer, digest: documents.privateComponentOfferDigest(offer) };
    const mapping: BrandNeutralSpecMapping = { format: "mutiny-brand-neutral-mapping/v1", offerDigest: offerPin.digest,
      requirements: [{ id: "required-output", conditions, metric: "heating_output", requiredBounds: ["minimum", "maximum"] }],
      confirmations: [{ id: "required-output", claimId: "confirmed-output", claimedSource: source,
        reviewSource: { id: "synthetic-review", revision: "01", digest: "sha256:" + "2".repeat(64), sourceLine: "Review#1" } }] };
    const mapPin = { mapping, digest: documents.brandNeutralMappingDigest(mapping) };
    // The internal mapping review is deliberately not reported in this public draft.
    ctx.report("Brand-neutral specification draft", documents.brandNeutralSpecification(offerPin, catalogPin, mapPin));
  },
});
