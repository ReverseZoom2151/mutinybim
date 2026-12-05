/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { componentCatalogDigest, reviewComponentRatings, type ComponentCatalog, type ComponentRatingQuery } from "../src/documents/component-catalog";

const source = { id: "synthetic-tests", revision: "01", digest: "sha256:" + "a".repeat(64), sourceLine: "Example!6" };
const conditions = { mode: "heating", ambient: { value: 7, unit: "degC" }, inletTemperature: null, pressure: null } as const;
const heat = { id: "retained-test", metric: "heating_output", basis: "test", conditions, source,
  range: { unit: "W", minimum: 8000, typical: 9000, maximum: 10000 } } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "synth", revision: "03", variants: [
  { id: "small-variant", componentId: "model-series", modelVariant: "small", family: "heat_provider", ratings: [
    heat,
    { ...heat, id: "cool-range", conditions: { ...conditions, ambient: { value: -7, unit: "degC" } },
      range: { unit: "kW", minimum: 5, typical: 6, maximum: 7 } },
    { ...heat, id: "nameplate", metric: "real_power_input", basis: "nameplate", range: { unit: "kW", minimum: null, typical: 4, maximum: null } },
  ] },
  { id: "large-variant", componentId: "model-series", modelVariant: "large", family: "heat_provider", ratings: [
    { ...heat, id: "large-test", range: { ...heat.range, minimum: 18000, typical: 19000, maximum: 20000 } },
  ] },
] };
const q: ComponentRatingQuery = { variantId: "small-variant", conditions, purpose: "design_comparison", metrics: ["heating_output", "real_power_input"] };
const pin = (row = catalog) => ({ catalog: row, digest: componentCatalogDigest(row) });

test("normalizes typed bounds and exact conditions without treating nameplate input as design performance", () => {
  const found = reviewComponentRatings(pin(), q);
  expect(found).toMatchObject({ variant: { id: "small-variant" }, conditions: { ambientK: 280.15 }, fields: [
    { metric: "heating_output", status: "comparable", range: { unit: "kW", minimum: 8, typical: 9, maximum: 10 }, otherConditions: 1 },
    { metric: "real_power_input", status: "other_basis_only", range: null, evidence: [{ id: "nameplate", basis: "nameplate" }] },
  ] });
  const equivalent = reviewComponentRatings(pin(), { ...q, conditions: { ...conditions, ambient: { value: 44.6, unit: "degF" } } });
  expect(equivalent.receiptId).toBe(found.receiptId);
  expect(reviewComponentRatings(pin(), { ...q, variantId: "large-variant" }).fields[0]?.range?.typical).toBe(19);
  expect(reviewComponentRatings(pin(), { ...q, purpose: "nameplate_lookup" }).fields[1]).toMatchObject({ status: "comparable", range: { minimum: null, typical: 4, maximum: null } });
  expect(reviewComponentRatings(pin(), { ...q, conditions: { ...conditions, ambient: { value: 0, unit: "degC" } } }).fields[0]?.status).toBe("conditions_differ");
  expect(reviewComponentRatings(pin(), { ...q, conditions: { ...conditions, ambient: null } }).fields[0]?.status).toBe("conditions_required");
});

test("refuses conflicting same-condition claims, wrong units, unordered ranges and stale sources", () => {
  const change = (ratings: ComponentCatalog["variants"][number]["ratings"]): ComponentCatalog =>
    ({ ...catalog, variants: [{ ...catalog.variants[0]!, ratings }, catalog.variants[1]!] });
  expect(reviewComponentRatings(pin(change([heat, { ...heat, id: "conflicting", basis: "design", range: { ...heat.range, maximum: 12000 } }])), q).fields[0])
    .toMatchObject({ status: "conflicting", range: null, evidence: [{ id: "retained-test" }, { id: "conflicting" }] });
  expect(() => pin(change([{ ...heat, range: { ...heat.range, unit: "VA" } }]))).toThrow("does not match");
  expect(() => pin(change([{ ...heat, range: { ...heat.range, typical: 12 } }]))).toThrow("minimum, typical, maximum order");
  expect(() => pin(change([{ ...heat, conditions: { ...conditions, ambient: { value: -1, unit: "K" } } }]))).toThrow("absolute zero");
  expect(() => reviewComponentRatings({ ...pin(), catalog: { ...catalog, revision: "stale" } }, q)).toThrow("exact retained revision");
  expect(() => reviewComponentRatings(pin(), { ...q, variantId: "guessed" })).toThrow("exact retained catalog variant");
});
