// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { convert, isUnitCode, unitAllowed, type Kind, type UnitCode } from "@permitzip/bim-units";
import { canonicalBytes, payloadDigest } from "../authorship/canonical";

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value));
const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/u);
const source = z.strictObject({ id: label, revision: label, digest, sourceLine: label });
const unitCode = z.custom<UnitCode>((value) => typeof value === "string" && isUnitCode(value));
const amount = z.strictObject({ value: z.number().finite(), unit: unitCode });

/** Generic in-house field names, never manufacturer's labels or inferred parts. */
export const COMPONENT_METRICS = {
  heating_output: { kind: "thermal_power", unit: "kW", operating: true },
  cooling_output: { kind: "thermal_power", unit: "kW", operating: true },
  real_power_input: { kind: "power_real", unit: "kW", operating: true },
  air_delivery: { kind: "flow_air", unit: "m3/s", operating: true },
  liquid_delivery: { kind: "flow_liquid", unit: "L/s", operating: true },
  pressure_drop: { kind: "pressure", unit: "Pa", operating: true },
  overall_length: { kind: "length", unit: "mm", operating: false },
  overall_width: { kind: "length", unit: "mm", operating: false },
  overall_height: { kind: "length", unit: "mm", operating: false },
  dry_mass: { kind: "mass", unit: "kg", operating: false },
} as const satisfies Record<string, { readonly kind: Kind; readonly unit: UnitCode; readonly operating: boolean }>;
export type ComponentMetric = keyof typeof COMPONENT_METRICS;
const metric = z.enum(Object.keys(COMPONENT_METRICS) as ComponentMetric[]);
const mode = z.enum(["heating", "cooling", "delivery", "standby", "dimensions"]);
export const componentConditionsSchema = z.strictObject({
  mode, ambient: amount.nullable(), inletTemperature: amount.nullable(), pressure: amount.nullable(),
});
const conditions = componentConditionsSchema;
const range = z.strictObject({ unit: unitCode, minimum: z.number().finite().nullable(), typical: z.number().finite().nullable(), maximum: z.number().finite().nullable() });
const claim = z.strictObject({
  id: label, metric, basis: z.enum(["nameplate", "design", "test"]), conditions, range, source,
});
const catalogSchema = z.strictObject({
  format: z.literal("mutiny-component-catalog/v1"), id: label, revision: label,
  variants: z.array(z.strictObject({ id: label, componentId: label, modelVariant: label,
    family: z.enum(["air_treatment", "heat_provider", "circulation", "storage", "other"]),
    ratings: z.array(claim).min(1).max(80),
  })).min(1).max(120),
});
const querySchema = z.strictObject({
  variantId: label, metrics: z.array(metric).min(1).max(14), conditions, purpose: z.enum(["design_comparison", "nameplate_lookup"]),
});
export type ComponentCatalog = z.input<typeof catalogSchema>;
export type PinnedComponentCatalog = { readonly catalog: ComponentCatalog; readonly digest: string };
export type ComponentRatingQuery = z.input<typeof querySchema>;
const hash = (value: object) => payloadDigest(canonicalBytes(value));

function inUnit(value: number, unit: UnitCode, kind: Kind, target: UnitCode): number {
  if (!unitAllowed(kind, unit)) throw new Error(`The unit ${unit} does not match the catalog quantity ${kind}.`);
  const converted = Math.round(convert(value, unit, target) * 1e9) / 1e9;
  if (!Number.isFinite(converted) || Math.abs(converted) > 1e12) throw new Error("A catalog quantity is outside the supported numeric range.");
  return converted;
}

function normalizedConditions(input: z.infer<typeof conditions>) {
  const temp = (value: z.infer<typeof amount> | null) => {
    if (!value) return null;
    const K = inUnit(value.value, value.unit, "temperature", "K");
    if (K < 0) throw new Error("Catalog temperature is below absolute zero.");
    return K;
  };
  const pressurePa = input.pressure && inUnit(input.pressure.value, input.pressure.unit, "pressure", "Pa");
  if (pressurePa !== null && pressurePa < 0) throw new Error("Catalog condition pressure cannot be negative.");
  return { mode: input.mode, ambientK: temp(input.ambient), inletK: temp(input.inletTemperature), pressurePa };
}

function normalizedRating(input: z.infer<typeof claim>) {
  const { kind, unit } = COMPONENT_METRICS[input.metric];
  const convertBound = (value: number | null) => value === null ? null : inUnit(value, input.range.unit, kind, unit);
  const values = { minimum: convertBound(input.range.minimum), typical: convertBound(input.range.typical), maximum: convertBound(input.range.maximum) };
  const defined = [values.minimum, values.typical, values.maximum].filter((v): v is number => v !== null);
  if (!defined.length || defined.some((value, i) => value < 0 || (i > 0 && value < defined[i - 1]!))) {
    throw new Error(`Catalog claim ${input.id} needs one or more non-negative bounds in minimum, typical, maximum order.`);
  }
  return { id: input.id, metric: input.metric, basis: input.basis, conditions: normalizedConditions(input.conditions), range: { ...values, unit }, source: input.source };
}

function validated(input: ComponentCatalog) {
  const catalog = catalogSchema.parse(input);
  const variants = new Set<string>(), claims = new Set<string>();
  for (const variant of catalog.variants) {
    if (variants.has(variant.id)) throw new Error("A catalog variant ID was repeated.");
    variants.add(variant.id);
    for (const rating of variant.ratings) {
      if (claims.has(rating.id)) throw new Error("A catalog claim ID was repeated.");
      claims.add(rating.id);
      normalizedRating(rating);
    }
  }
  if (claims.size > 500) throw new Error("Open at most 500 claims in one component catalog.");
  return catalog;
}

/** Pin declared technical inputs without validating the manufacturer or its certification. */
export function componentCatalogDigest(input: ComponentCatalog): string {
  return hash(validated(input));
}

function conditionComplete(metric: ComponentMetric, context: ReturnType<typeof normalizedConditions>): boolean {
  if (!COMPONENT_METRICS[metric].operating) return context.mode === "dimensions";
  if (context.mode === "dimensions" || context.ambientK === null) return false;
  if (metric === "heating_output") return context.mode === "heating";
  if (metric === "cooling_output") return context.mode === "cooling";
  return !["air_delivery", "liquid_delivery", "pressure_drop"].includes(metric) || context.pressurePa !== null;
}

/** Find exact comparable evidence; a nameplate rating remains a separate reference. */
export function reviewComponentRatings(input: PinnedComponentCatalog, request: unknown) {
  const catalog = validated(input.catalog);
  if (hash(catalog) !== input.digest) throw new Error("The catalog differs from the exact retained revision.");
  const query = querySchema.parse(request), context = normalizedConditions(query.conditions);
  if (new Set(query.metrics).size !== query.metrics.length) throw new Error("Name each requested catalog metric only once.");
  const variant = catalog.variants.find((row) => row.id === query.variantId);
  if (!variant) throw new Error("Use an exact retained catalog variant ID.");
  const ratings = variant.ratings.map(normalizedRating);
  const fields = [...query.metrics].sort().map((metricId) => {
    const known = ratings.filter((rating) => rating.metric === metricId);
    const exact = known.filter((rating) => hash(rating.conditions) === hash(context));
    const candidates = exact.filter((rating) => query.purpose === "design_comparison" ? rating.basis !== "nameplate" : rating.basis === "nameplate");
    const rangeCount = new Set(candidates.map((rating) => hash(rating.range))).size;
    const status = !known.length ? "missing" : query.purpose === "design_comparison" && !conditionComplete(metricId, context) ? "conditions_required"
      : !exact.length ? "conditions_differ" : !candidates.length ? "other_basis_only" : rangeCount > 1 ? "conflicting" : "comparable";
    return { metric: metricId, status, range: status === "comparable" ? candidates[0]!.range : null,
      evidence: exact.map(({ id, basis, source, range }) => ({ id, basis, source, range })), otherConditions: known.length - exact.length };
  });
  const body = {
    format: "mutiny-component-rating-review/v1" as const, catalog: { id: catalog.id, revision: catalog.revision, digest: input.digest },
    variant: { id: variant.id, componentId: variant.componentId, modelVariant: variant.modelVariant, family: variant.family },
    purpose: query.purpose, conditions: context, fields,
    limits: ["Comparable means recorded at the same requested conditions and evidence basis. It is not a suitable design, interpolation, or approved certification.",
      "Nameplate values are reference evidence, not design performance."],
  };
  return { ...body, receiptId: hash(body) };
}
export type ComponentRatingReview = ReturnType<typeof reviewComponentRatings>;
