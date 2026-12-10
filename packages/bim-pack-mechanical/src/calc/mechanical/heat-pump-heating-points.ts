// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, type CalcIssue } from "@permitzip/bim-calc";
import { canonicalBytes, payloadDigest, type BimElement, type ChartKind, type ModelState } from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { z } from "zod";

/** A bounded JSON value on the saved mechanical part type, not a catalog default. */
export const HEAT_PUMP_HEATING_POINTS_PARAM = "heat_pump_heating_points";
const temp = z.number().finite().min(250).max(400);
const flow = z.number().finite().min(1e-8).max(20);
const unit = <K extends string>(kind: K, value: z.ZodNumber) => z.strictObject({ kind: z.literal(kind), value });
const conditions = z.strictObject({
  sourceLiquidFlow: unit("flow_liquid", flow),
  loadLiquidFlow: unit("flow_liquid", flow),
  loadLeavingTemperature: unit("temperature", temp),
});
const point = z.strictObject({
  sourceEnteringTemperature: unit("temperature", temp),
  heatingCapacity: unit("thermal_power", z.number().finite().min(1).max(100e6)),
  cop: unit("ratio", z.number().finite().min(0.1).max(100)),
});
const curveSchema = z.strictObject({
  model: z.literal("water-to-water-full-load-heating-v1"),
  sourceRef: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,119}$/),
  conditions,
  points: z.array(point).min(2).max(32),
}).refine((curve) => curve.points.every((p, i) => i === 0 || p.sourceEnteringTemperature.value > curve.points[i - 1]!.sourceEnteringTemperature.value),
  { path: ["points"], message: "Enter strictly increasing source water temperatures without duplicate points." });

type Curve = z.infer<typeof curveSchema>;
const inputs = z.strictObject({
  part_id: z.string().trim().min(1).max(200).describe("Exact saved mechanical part instance ID."),
  source_entering_k: temp.describe("Source-side entering water temperature in kelvin."),
  source_flow_m3_s: flow.describe("Source water flow in cubic metres per second, at the reviewed rating basis."),
  load_flow_m3_s: flow.describe("Load water flow in cubic metres per second, at the reviewed rating basis."),
  load_leaving_k: temp.describe("Load-side leaving water temperature in kelvin, at the reviewed rating basis."),
});

type OperatingPoint = z.infer<typeof inputs>;
const EXAMPLE = { part_id: "m27-heat-pump", source_entering_k: 278.15, source_flow_m3_s: 0.0007, load_flow_m3_s: 0.0009, load_leaving_k: 308.15 };
const LIMIT = "Full-load water-to-water heating rating only. This does not size equipment or include pumping, auxiliary heat, part-load staging or defrost.";
const METHOD = methodCite("Linear interpolation of authored equipment rating points", "Capacity and COP each use the two enclosing temperatures, then electric input = capacity / COP.");
const invalid = (reason: string) => ({ ok: false as const, reason });
const live = (row: BimElement | undefined) => row !== undefined && !("deleted" in row && row.deleted);

function readCurve(model: ModelState, id: string) {
  const part = model.elements[id];
  const type = part?.kind === "part" && live(part) ? model.elements[part.typeId] : undefined;
  if (part?.kind !== "part" || type?.kind !== "part_type" || !live(type) || type.definition.category !== "mechanical_equipment") {
    return invalid("Pick a saved mechanical part instance with its native equipment type.");
  }
  const raw = type.definition.typeValues[HEAT_PUMP_HEATING_POINTS_PARAM];
  if (!type.definition.typeParams.some((p) => p.name === HEAT_PUMP_HEATING_POINTS_PARAM && p.kind === "text") ||
      typeof raw !== "string" || raw.length > 10_000) {
    return invalid("The saved type does not carry an authored heating rating curve. No constant COP or default is substituted.");
  }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return invalid("The saved heating rating curve is not readable JSON."); }
  const record = curveSchema.safeParse(parsed);
  if (!record.success) {
    const issue = record.error.issues[0];
    return invalid(`The saved heating rating curve is incomplete or invalid (${issue?.path.join(".") || "rating"}). ${issue?.message ?? ""}`);
  }
  return { ok: true as const, curve: record.data, partId: part.id, mark: part.mark?.trim() || part.id,
    typeId: type.id, typeVersion: type.version, curveDigest: payloadDigest(canonicalBytes(record.data)) };
}

const matches = (a: number, b: number) => Math.abs(a - b) <= 1e-10 * Math.max(Math.abs(a), Math.abs(b));
function evaluate(curve: Curve, at: OperatingPoint) {
  const basis = curve.conditions;
  if (!matches(at.source_flow_m3_s, basis.sourceLiquidFlow.value) || !matches(at.load_flow_m3_s, basis.loadLiquidFlow.value) ||
      !matches(at.load_leaving_k, basis.loadLeavingTemperature.value)) {
    return invalid("Source or load water flow, or load leaving temperature, is outside the saved rating basis. Use a matching reviewed curve.");
  }
  // Equivalent temperature units may leave a fractional ULP when converted to kelvin.
  const exactAt = curve.points.findIndex((p) => Math.abs(p.sourceEnteringTemperature.value - at.source_entering_k) <= 1e-9);
  const upper = exactAt >= 0 ? exactAt : curve.points.findIndex((p) => p.sourceEnteringTemperature.value > at.source_entering_k);
  if (upper < 0 || (exactAt < 0 && upper === 0)) {
    return invalid("Source entering water temperature is outside the saved rating points. The curve is not extrapolated.");
  }
  const hi = curve.points[upper]!;
  const exact = exactAt >= 0;
  const lo = exact ? hi : curve.points[upper - 1]!;
  const fraction = exact ? 0 : (at.source_entering_k - lo.sourceEnteringTemperature.value) /
    (hi.sourceEnteringTemperature.value - lo.sourceEnteringTemperature.value);
  const mix = (a: number, b: number) => a + (b - a) * fraction;
  const capacityW = mix(lo.heatingCapacity.value, hi.heatingCapacity.value);
  const cop = mix(lo.cop.value, hi.cop.value);
  return { ok: true as const, method: exact ? "rating_point" as const : "interpolated" as const,
    lower: lo, upper: hi, fraction, capacityW, cop, inputW: capacityW / cop };
}

type RatingDetail = ReturnType<typeof invalid> | (Extract<ReturnType<typeof evaluate>, { ok: true }> & {
  readonly modelId: string;
  readonly revision: ModelState["revision"];
  readonly partId: string;
  readonly typeId: string;
  readonly typeVersion: number;
  readonly sourceRef: string;
  readonly curveDigest: string;
  readonly conditions: Curve["conditions"];
  readonly sourceEnteringTemperature: { readonly kind: "temperature"; readonly value: number };
});

export const heatPumpHeatingPointCalc = defineCalc<typeof inputs, RatingDetail>({
  id: "mech.heat_pump_heating_point", version: "1.0.0", domain: "mechanical", title: "Heat pump full-load heating rating point",
  summary: "Read one saved mechanical part's water-to-water heating rating curve. At matching fixed water flows and load-side leaving temperature, report an exact or interpolated capacity and COP. Never extrapolates or uses a constant COP.",
  codeFamily: null, needsModel: true, modelKinds: ["part", "part_type"], input: inputs, example: EXAMPLE,
  run: (at, ctx) => {
    const refuse = (reason: string) => ({ values: [], steps: [], issues: [{ severity: "error", message: reason, cite: [METHOD] }] as CalcIssue[], detail: invalid(reason) });
    if (!ctx.model) return refuse("A saved model is required to read the heat pump rating points.");
    const data = readCurve(ctx.model, at.part_id);
    if (!data.ok) return refuse(data.reason);
    const op = evaluate(data.curve, at);
    if (!op.ok) return refuse(op.reason);
    const cite = [METHOD, methodCite(data.curve.sourceRef, "Authored rating points", "Source reference supplied by the equipment type author.")];
    const degreesC = (k: number) => Number(convert(k, "K", "degC").toFixed(4));
    const lowerC = degreesC(op.lower.sourceEnteringTemperature.value);
    const upperC = degreesC(op.upper.sourceEnteringTemperature.value);
    const atC = degreesC(at.source_entering_k);
    return {
      values: [
        { key: "heating_capacity_kw", label: "Full-load heating capacity", value: op.capacityW / 1000, unit: "kW", cite },
        { key: "cop", label: "Heating COP", value: op.cop, unit: "1", cite },
        { key: "equipment_input_kw", label: "Full-load equipment electric input from the rating", value: op.inputW / 1000, unit: "kW", cite },
      ],
      steps: [{ label: "Source water operating point", detail: op.method === "rating_point" ? `${atC} °C, exact authored rating point.` :
        `${atC} °C, linearly interpolated from the ${lowerC} and ${upperC} °C rating points.`, cite }],
      issues: [{ severity: "info", message: LIMIT, cite }],
      detail: { ...op, modelId: ctx.model.modelId, revision: ctx.model.revision, partId: data.partId, typeId: data.typeId,
        typeVersion: data.typeVersion, sourceRef: data.curve.sourceRef, curveDigest: data.curveDigest, conditions: data.curve.conditions,
        sourceEnteringTemperature: { kind: "temperature" as const, value: at.source_entering_k } },
    };
  },
});

export const HEAT_PUMP_HEATING_CHART_ID = "mechanical.heat_pump_heating_points";
export const HEAT_PUMP_HEATING_CHART: ChartKind = {
  id: HEAT_PUMP_HEATING_CHART_ID, label: "Heat pump heating rating points",
  evaluate(model, params) {
    const axis = params.display;
    if (typeof params.partId !== "string" || (axis !== "capacity" && axis !== "cop")) return { reason: "Select one equipment part and heating capacity or COP." };
    const data = readCurve(model, params.partId);
    if (!data.ok) return { reason: data.reason };
    const celsius = (k: number) => convert(k, "K", "degC");
    const points = data.curve.points.map((p) => ({ x: celsius(p.sourceEnteringTemperature.value), y: axis === "capacity" ? p.heatingCapacity.value / 1000 : p.cop.value }));
    const xMin = points[0]!.x, xMax = points[points.length - 1]!.x;
    const yMax = Math.max(...points.map((p) => p.y));
    return {
      title: `${data.mark} water-to-water heating ratings — ${axis === "capacity" ? "capacity" : "COP"}`,
      x: { label: "Source entering water (°C)", min: xMin, max: xMax, step: (xMax - xMin) / 4 },
      y: { label: axis === "capacity" ? "Heating capacity (kW)" : "Heating COP", min: 0, max: yMax * 1.1, step: yMax / 4 },
      series: [{ id: "authored-ratings", label: "Authored rating points", points, emphasis: true }],
      markers: points.map((p) => ({ at: p, label: String(p.y) })),
      note: `Source: ${data.curve.sourceRef}. ${celsius(data.curve.conditions.loadLeavingTemperature.value)} °C load leaving water. Rated flows only. No extrapolation.`,
    };
  },
};
