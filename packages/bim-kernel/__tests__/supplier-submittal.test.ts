// SPDX-License-Identifier: Apache-2.0
import { componentCatalogDigest, type ComponentCatalog } from "../src/documents/component-catalog";
import { compareSupplierSubmittalRevisions, reviewSupplierSubmittal, submittalApplicabilityScopeDigest, submittalSelectionBasis, supplierSubmittalDigest,
  type SubmittalApplicabilityScope,
  type SubmittalPageObservation, type SupplierSubmittal } from "../src/documents/supplier-submittal";
import type { Revision } from "../src/types";

const hash = (marker: string) => "sha256:" + marker.repeat(64);
const source = { id: "doc", revision: "02", digest: hash("1") };
const conditions = { mode: "dimensions", ambient: null, inletTemperature: null, pressure: null } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "sample", revision: "01", variants: [
  { id: "small", componentId: "demo", modelVariant: "small", family: "air_treatment", ratings: [
    { id: "small-width", source: { ...source, sourceLine: "Datasheet#1" }, metric: "overall_width", basis: "design",
      conditions, range: { unit: "mm", minimum: 250, typical: null, maximum: 450 } },
  ] },
  { id: "large", componentId: "demo", modelVariant: "large", family: "air_treatment", ratings: [
    { id: "large-width", source: { ...source, sourceLine: "Datasheet#2" }, metric: "overall_width", basis: "design", conditions,
      range: { unit: "mm", minimum: 500, typical: null, maximum: 600 } },
  ] },
] };
const catalogPin = { catalog, digest: componentCatalogDigest(catalog) };
const model = { modelId: "test-model", revision: 3 as Revision, elements: {} };
const slot = (id: string, role: SupplierSubmittal["slots"][number]["role"], page: number, marker: string) => ({ id, role, source, page, pageDigest: hash(marker) });
const submittal: SupplierSubmittal = { format: "mutiny-submittal/v1", id: "sample", revision: "02", catalogDigest: catalogPin.digest,
  model: submittalSelectionBasis(model, []).model, validity: { from: "2027-01-01", through: "2027-02-01" },
  slots: [slot("cover", "cover", 1, "2"), slot("bom", "bill_of_materials", 2, "3"), slot("small-sheet", "datasheet", 3, "4"),
    slot("copy", "datasheet", 4, "4"), slot("claim", "certification", 5, "5")],
  cover: [{ itemKey: "test", variantId: "small", quantity: 1, slot: "cover", row: "Line 6" }],
  bill: [{ itemKey: "test", variantId: "large", quantity: 2, slot: "bom", row: "Line 7" }],
  selected: [{ itemKey: "test", variantId: "small", elements: [{ elementId: "supposed-record", elementVersion: 1, typeId: "type", typeVersion: 1 }] }],
  datasheets: [{ slot: "small-sheet", variantId: "small", datasheetRevision: "04" }],
  claimedCertifications: [{ slot: "claim", variantId: "small", scheme: "Example certification", reference: "Statement 3" }],
};
const observed: SubmittalPageObservation[] = submittal.slots.map(({ id: slot, source, page, pageDigest }) => ({ slot, source, page, pageDigest }));
const review = (input = submittal, bytes = observed, date = "2027-02-01") => reviewSupplierSubmittal(model,
  { submittal: input, digest: supplierSubmittalDigest(input) }, catalogPin, bytes, date);

test("keeps all slots and groups exactly observed identical bytes without verifying certification", () => {
  const result = review();
  expect(result.validity.status).toBe("within_period");
  expect(result.slots.map(({ id }) => id)).toEqual(["cover", "bom", "small-sheet", "copy", "claim"]);
  expect(result.views.find(({ pageDigest }) => pageDigest === hash("4"))).toEqual({ pageDigest: hash("4"), representative: "small-sheet", slotIds: ["small-sheet", "copy"] });
  expect(result.datasheets).toMatchObject([{ datasheetRevision: "04", pageMatched: true }]);
  expect(result.claimedCertifications).toMatchObject([{ pageMatched: true, certificationVerified: false }]);
  expect(result.equipment).toMatchObject([{ authoredVariant: "small", chosenVariant: null, cover: { variantId: "small" }, bill: { variantId: "large" },
    issues: ["variant_mismatch", "quantity_mismatch", "datasheet_unverified", "selected_model_mismatch"] }]);
  expect(result).toEqual(review(submittal, [...observed].reverse()));
});

test("does not collapse changed or unseen slots and flags stale cover, bill, and applicability", () => {
  const uncertain = observed.filter(({ slot }) => slot !== "bom").map((row) =>
    row.slot === "copy" ? { ...row, source: { ...row.source, revision: "03" } } : row.slot === "cover" ? { ...row, pageDigest: hash("9") } : row);
  const result = review(submittal, uncertain, "2027-02-02");
  expect(result.validity.status).toBe("expired");
  expect(result.slots.map(({ status }) => status)).toEqual(["changed", "missing", "matched", "changed", "matched"]);
  expect(result.views.find(({ pageDigest }) => pageDigest === hash("4"))?.slotIds).toEqual(["small-sheet"]);
  expect(result.equipment[0]?.issues).toEqual(expect.arrayContaining(["cover_unverified", "bill_unverified"]));
  expect(result.receiptId).not.toBe(review().receiptId);
});

test("rejects substituted model revisions, page roles, catalog revisions and duplicate page observations", () => {
  const pinned = { submittal, digest: supplierSubmittalDigest(submittal) };
  expect(() => reviewSupplierSubmittal({ ...model, revision: 4 as Revision }, pinned, catalogPin, observed, "2027-01-31")).toThrow(/exact saved revision/u);
  expect(() => reviewSupplierSubmittal(model, pinned, { ...catalogPin, digest: hash("6") }, observed, "2027-01-31")).toThrow(/exact retained/u);
  expect(() => review({ ...submittal, cover: [{ ...submittal.cover[0]!, slot: "claim" }] })).toThrow(/expected package role/u);
  expect(() => review(submittal, [...observed, observed[0]!])).toThrow(/one observation/u);
  expect(() => submittalSelectionBasis(model, ["missing"])).toThrow(/selected parts/u);
});

test("compares observed page bytes separately from page slot movement and preserves both revisions", () => {
  const before = { pin: { submittal, digest: supplierSubmittalDigest(submittal) }, catalog: catalogPin, observed };
  const revised: SupplierSubmittal = { ...submittal, revision: "03",
    slots: submittal.slots.map((slot) => slot.id === "copy" ? { ...slot, page: 8 } : slot.id === "bom" ? { ...slot, pageDigest: hash("b") } : slot) };
  const after = { pin: { submittal: revised, digest: supplierSubmittalDigest(revised) }, catalog: catalogPin,
    observed: revised.slots.filter(({ id }) => id !== "claim").map(({ id: slot, source, page, pageDigest }) => ({ slot, source, page, pageDigest })) };
  const scope: SubmittalApplicabilityScope = { format: "mutiny-submittal-applicability/v1", previousDigest: before.pin.digest, currentDigest: after.pin.digest,
    checks: [{ itemKey: "test", metric: "overall_width", conditions, requiredBounds: ["minimum"],
      anchor: { ...observed.find(({ slot }) => slot === "small-sheet")!, sourceLine: "Datasheet#1",
        region: { x: 0.1, y: 0.1, width: 0.8, height: 0.7 } } }] };
  const pin = { scope, digest: submittalApplicabilityScopeDigest(scope) };
  const result = compareSupplierSubmittalRevisions(model, before, after, pin, "2027-01-30");
  expect(result.previous.digest).toBe(before.pin.digest);
  expect(result.current.digest).toBe(after.pin.digest);
  expect(result.pageChanges.map(({ id, status }) => [id, status])).toEqual([
    ["bom", "changed"], ["claim", "unresolved"], ["copy", "same_page_bytes_new_source"], ["cover", "unchanged"], ["small-sheet", "unchanged"],
  ]);
  expect(result.applicability[0]).toMatchObject({ status: "selection_unresolved", evidence: null });
  const tampered = { ...scope, previousDigest: after.pin.digest };
  expect(() => compareSupplierSubmittalRevisions(model, before, after, { ...pin, scope: tampered }, "2027-01-30")).toThrow("retained applicability scope");
});
