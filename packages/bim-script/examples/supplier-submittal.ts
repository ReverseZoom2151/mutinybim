// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, type ComponentCatalog, type SupplierSubmittal, type SubmittalApplicabilityScope } from "@permitzip/bim-script";

const source = { id: "synthetic-submittal", revision: "02", digest: "sha256:" + "1".repeat(64) };
const conditions = { mode: "dimensions", ambient: null, inletTemperature: null, pressure: null } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "synthetic-catalog", revision: "01", variants: [
  { id: "sample-small", componentId: "example-source", modelVariant: "small", family: "air_treatment", ratings: [
    { id: "small-width", source: { ...source, sourceLine: "Datasheet#1" }, metric: "overall_width", basis: "design", conditions,
      range: { unit: "mm", minimum: null, typical: 450, maximum: null } },
  ] },
  { id: "sample-large", componentId: "example-source", modelVariant: "large", family: "air_treatment", ratings: [
    { id: "large-width", source: { ...source, sourceLine: "Datasheet#2" }, metric: "overall_width", basis: "design", conditions,
      range: { unit: "mm", minimum: null, typical: 600, maximum: null } },
  ] },
] };
const page = (id: string, role: SupplierSubmittal["slots"][number]["role"], page: number, marker: string) =>
  ({ id, role, source, page, pageDigest: "sha256:" + marker.repeat(64) });

export default defineScript({
  kind: "layout",
  reads: { kinds: ["part", "part_type"] },
  parameters: {},
  run(ctx) {
    // Synthetic package and authored association, not a real manufacturer's specification.
    const basis = documents.submittalSelectionBasis(ctx, ctx.model.find("rtu-1") ? ["rtu-1"] : []);
    const catalogPin = { catalog, digest: documents.componentCatalogDigest(catalog) };
    const slots = [page("cover", "cover", 1, "2"), page("bill", "bill_of_materials", 2, "3"),
      page("small-data", "datasheet", 3, "4"), page("small-copy", "datasheet", 4, "4"),
      page("large-data", "datasheet", 5, "5"), page("claim", "certification", 6, "6")];
    const submittal: SupplierSubmittal = { format: "mutiny-submittal/v1", id: "example-submittal", revision: "02",
      catalogDigest: catalogPin.digest, model: basis.model, validity: { from: "2027-01-01", through: "2027-02-01" }, slots,
      cover: [{ itemKey: "unit", variantId: "sample-small", quantity: 1, slot: "cover", row: "Line 6" }],
      bill: [{ itemKey: "unit", variantId: "sample-large", quantity: 2, slot: "bill", row: "Line 4" }],
      selected: basis.elements.length ? [{ itemKey: "unit", variantId: "sample-small", elements: basis.elements }] : [],
      datasheets: [{ slot: "small-data", variantId: "sample-small", datasheetRevision: "04" },
        { slot: "large-data", variantId: "sample-large", datasheetRevision: "07" }],
      claimedCertifications: [{ slot: "claim", variantId: "sample-small", scheme: "Example program", reference: "Statement 12" }],
    };
    const observed = slots.map(({ id: slot, source, page, pageDigest }) => ({ slot, source, page, pageDigest }));
    const previous = { pin: { submittal, digest: documents.supplierSubmittalDigest(submittal) }, catalog: catalogPin, observed };
    ctx.report("Internal supplier submittal", documents.reviewSupplierSubmittal(ctx, previous.pin, catalogPin, observed, "2027-01-15"));

    const revisedSlots = slots.map((slot) => slot.id === "bill" ? { ...slot, pageDigest: "sha256:" + "7".repeat(64) } : slot);
    const revised: SupplierSubmittal = { ...submittal, revision: "03", slots: revisedSlots,
      bill: [{ itemKey: "unit", variantId: "sample-small", quantity: 1, slot: "bill", row: "Line 4" }] };
    const current = { pin: { submittal: revised, digest: documents.supplierSubmittalDigest(revised) }, catalog: catalogPin,
      observed: revisedSlots.map(({ id: slot, source, page, pageDigest }) => ({ slot, source, page, pageDigest })) };
    const sheet = current.observed.find((slot) => slot.slot === "small-data")!;
    const scope: SubmittalApplicabilityScope = { format: "mutiny-submittal-applicability/v1", previousDigest: previous.pin.digest,
      currentDigest: current.pin.digest, checks: [{ itemKey: "unit", metric: "overall_width", conditions, requiredBounds: ["typical"],
        anchor: { ...sheet, sourceLine: "Datasheet#1", region: { x: 0.1, y: 0.2, width: 0.3, height: 0.2 } } }] };
    ctx.report("Internal submittal revision comparison", documents.compareSupplierSubmittalRevisions(ctx, previous, current,
      { scope, digest: documents.submittalApplicabilityScopeDigest(scope) }, "2027-01-15"));
  },
});
