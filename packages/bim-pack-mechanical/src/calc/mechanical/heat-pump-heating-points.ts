// SPDX-License-Identifier: Apache-2.0
import { defineCalc, methodCite, type CalcIssue } from "@permitzip/bim-calc";
import {
  canonicalBytes,
  evaluatePerformanceCurve,
  organizationOf,
  payloadDigest,
  performanceCurveIssues,
  type BimElement,
  type ChartKind,
  type LookupPerformanceCurveND,
  type ModelState,
  type PartSectionCurveRef,
} from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { z } from "zod";

/**
 * Full-load heating ratings of a water-to-water heat pump, read from the shared
 * kernel `PerformanceCurve` tables on its saved part type (`definition.curves`).
 *
 * Two `table_lookup_nd` curves carry the authored rating points:
 * `heating_capacity` (W) and `heating_cop` (unitless). Both use the same four
 * named axes. `source_entering_temperature` (K) holds the rated points. The
 * other three axes, `load_leaving_temperature` (K), `source_liquid_flow` and
 * `load_liquid_flow` (m3/s), each hold the one fixed rating condition. A curve
 * may be inline or a key into the model's shared performance curves.
 */
export const HEAT_PUMP_HEATING_CAPACITY_CURVE = "heating_capacity";
export const HEAT_PUMP_HEATING_COP_CURVE = "heating_cop";
/** Text type value naming the reviewed rating source (cut sheet, test report). */
export const HEAT_PUMP_RATING_SOURCE_PARAM = "rating_source";

export const HEAT_PUMP_RATING_AXES = {
  sourceEnteringTemperature: { variable: "source_entering_temperature", unit: "K" },
  loadLeavingTemperature: { variable: "load_leaving_temperature", unit: "K" },
  sourceLiquidFlow: { variable: "source_liquid_flow", unit: "m3/s" },
  loadLiquidFlow: { variable: "load_liquid_flow", unit: "m3/s" },
} as const;
type AxisKey = keyof typeof HEAT_PUMP_RATING_AXES;
const AXIS_KEYS = Object.keys(HEAT_PUMP_RATING_AXES) as AxisKey[];
const BASIS_KEYS = ["loadLeavingTemperature", "sourceLiquidFlow", "loadLiquidFlow"] as const;
const MAX_POINTS = 32;

const temp = z.number().finite().min(250).max(400);
const flow = z.number().finite().min(1e-8).max(20);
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
const METHOD = methodCite(
  "Linear interpolation of authored equipment rating points",
  "Capacity and COP each come from the saved performance curve between the two enclosing source temperatures, then electric input = capacity / COP.",
);
const invalid = (reason: string) => ({ ok: false as const, reason });
const live = (row: BimElement | undefined) => row !== undefined && !("deleted" in row && row.deleted);

interface RatingPoint {
  readonly sourceEnteringTemperature: { readonly kind: "temperature"; readonly value: number };
  readonly heatingCapacity: { readonly kind: "thermal_power"; readonly value: number };
  readonly cop: { readonly kind: "ratio"; readonly value: number };
}

interface RatingBasis {
  readonly loadLeavingTemperature: { readonly kind: "temperature"; readonly value: number };
  readonly sourceLiquidFlow: { readonly kind: "flow_liquid"; readonly value: number };
  readonly loadLiquidFlow: { readonly kind: "flow_liquid"; readonly value: number };
}

interface ReadCurve {
  readonly ok: true;
  readonly capacity: LookupPerformanceCurveND;
  readonly cop: LookupPerformanceCurveND;
  /** Index of each named axis in the curves' axis order. */
  readonly axisIndex: Readonly<Record<AxisKey, number>>;
  readonly points: readonly RatingPoint[];
  readonly conditions: RatingBasis;
  readonly sourceRef: string;
  readonly curveRefs: { readonly capacity: string; readonly cop: string };
  readonly partId: string;
  readonly mark: string;
  readonly typeId: string;
  readonly typeVersion: number;
  readonly curveDigest: string;
}

function resolveRef(model: ModelState, ref: PartSectionCurveRef | undefined) {
  if (ref === undefined) return { curve: undefined, label: "missing" };
  if (typeof ref !== "string") return { curve: ref, label: "inline" };
  return { curve: organizationOf(model).performanceCurveByKey.get(ref)?.entry.curve, label: `model curve "${ref}"` };
}

function checkCurve(name: string, curve: unknown, dependentUnit: string): string | LookupPerformanceCurveND {
  if (!curve || typeof curve !== "object" || (curve as { kind?: unknown }).kind !== "table_lookup_nd") {
    return `The saved "${name}" curve must be a table lookup over the four rating axes.`;
  }
  const nd = curve as LookupPerformanceCurveND;
  const structural = performanceCurveIssues(nd);
  if (structural.length > 0) return `The saved "${name}" curve is invalid. ${structural[0]}`;
  if (nd.dependentUnit !== dependentUnit) return `The saved "${name}" curve must give its values in ${dependentUnit}.`;
  if (nd.axes.length !== AXIS_KEYS.length) return `The saved "${name}" curve must have exactly the four rating axes.`;
  for (const key of AXIS_KEYS) {
    const want = HEAT_PUMP_RATING_AXES[key];
    const axis = nd.axes.find((a) => a.variable === want.variable);
    if (!axis) return `The saved "${name}" curve has no "${want.variable}" axis.`;
    if (axis.unit !== want.unit) return `The "${want.variable}" axis of "${name}" must be in ${want.unit}.`;
    if (axis.interpolation === "cubic") return `The "${want.variable}" axis of "${name}" must use straight-line interpolation.`;
  }
  return nd;
}

function axisOf(curve: LookupPerformanceCurveND, key: AxisKey) {
  return curve.axes.find((a) => a.variable === HEAT_PUMP_RATING_AXES[key].variable)!;
}

const sameValues = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((v, i) => v === b[i]);

function readCurve(model: ModelState, id: string): ReadCurve | ReturnType<typeof invalid> {
  const part = model.elements[id];
  const type = part?.kind === "part" && live(part) ? model.elements[part.typeId] : undefined;
  if (part?.kind !== "part" || type?.kind !== "part_type" || !live(type) || type.definition.category !== "mechanical_equipment") {
    return invalid("Pick a saved mechanical part instance with its native equipment type.");
  }
  const def = type.definition;
  const capRef = resolveRef(model, def.curves?.[HEAT_PUMP_HEATING_CAPACITY_CURVE]);
  const copRef = resolveRef(model, def.curves?.[HEAT_PUMP_HEATING_COP_CURVE]);
  if (!capRef.curve || !copRef.curve) {
    return invalid(
      `The saved type has no "${HEAT_PUMP_HEATING_CAPACITY_CURVE}" and "${HEAT_PUMP_HEATING_COP_CURVE}" performance curves. No constant COP or default is substituted.`,
    );
  }
  const capacity = checkCurve(HEAT_PUMP_HEATING_CAPACITY_CURVE, capRef.curve, "W");
  if (typeof capacity === "string") return invalid(capacity);
  const cop = checkCurve(HEAT_PUMP_HEATING_COP_CURVE, copRef.curve, "1");
  if (typeof cop === "string") return invalid(cop);
  for (const key of AXIS_KEYS) {
    if (!sameValues(axisOf(capacity, key).values, axisOf(cop, key).values)) {
      return invalid(`The capacity and COP curves must share the same "${HEAT_PUMP_RATING_AXES[key].variable}" axis values.`);
    }
  }
  for (const key of BASIS_KEYS) {
    if (axisOf(capacity, key).values.length !== 1) {
      return invalid(`Give "${HEAT_PUMP_RATING_AXES[key].variable}" one fixed rating value. This reads a single rating basis.`);
    }
  }
  const temps = axisOf(capacity, "sourceEnteringTemperature").values;
  if (temps.length < 2 || temps.length > MAX_POINTS) {
    return invalid(`Enter between 2 and ${MAX_POINTS} source water temperatures in the rating curves.`);
  }
  const axisIndex = Object.fromEntries(
    AXIS_KEYS.map((k) => [k, capacity.axes.findIndex((a) => a.variable === HEAT_PUMP_RATING_AXES[k].variable)]),
  ) as Record<AxisKey, number>;
  const basis = (key: AxisKey) => axisOf(capacity, key).values[0]!;
  const at = (t: number) => {
    const coords = new Array<number>(AXIS_KEYS.length);
    for (const key of AXIS_KEYS) coords[axisIndex[key]] = key === "sourceEnteringTemperature" ? t : basis(key);
    return coords;
  };
  const points: RatingPoint[] = [];
  for (const t of temps) {
    const w = evaluatePerformanceCurve(capacity, at(t));
    const c = evaluatePerformanceCurve(cop, at(t));
    if (w === null || c === null || !(w > 0) || !(c > 0)) {
      return invalid("Every rating point needs a positive heating capacity and COP.");
    }
    points.push({
      sourceEnteringTemperature: { kind: "temperature", value: t },
      heatingCapacity: { kind: "thermal_power", value: w },
      cop: { kind: "ratio", value: c },
    });
  }
  const sourceRef = def.typeValues[HEAT_PUMP_RATING_SOURCE_PARAM];
  if (typeof sourceRef !== "string" || sourceRef.trim().length === 0) {
    return invalid(`Name the reviewed rating source in the type's "${HEAT_PUMP_RATING_SOURCE_PARAM}" value.`);
  }
  const conditions: RatingBasis = {
    loadLeavingTemperature: { kind: "temperature", value: basis("loadLeavingTemperature") },
    sourceLiquidFlow: { kind: "flow_liquid", value: basis("sourceLiquidFlow") },
    loadLiquidFlow: { kind: "flow_liquid", value: basis("loadLiquidFlow") },
  };
  return {
    ok: true,
    capacity,
    cop,
    axisIndex,
    points,
    conditions,
    sourceRef: sourceRef.trim(),
    curveRefs: { capacity: capRef.label, cop: copRef.label },
    partId: part.id,
    mark: part.mark?.trim() || part.id,
    typeId: type.id,
    typeVersion: type.version,
    curveDigest: payloadDigest(canonicalBytes({ capacity, cop, sourceRef: sourceRef.trim() })),
  };
}

const matches = (a: number, b: number) => Math.abs(a - b) <= 1e-10 * Math.max(Math.abs(a), Math.abs(b));

function evaluate(data: ReadCurve, at: OperatingPoint) {
  const basis = data.conditions;
  if (
    !matches(at.source_flow_m3_s, basis.sourceLiquidFlow.value) ||
    !matches(at.load_flow_m3_s, basis.loadLiquidFlow.value) ||
    !matches(at.load_leaving_k, basis.loadLeavingTemperature.value)
  ) {
    return invalid("Source or load water flow, or load leaving temperature, is outside the saved rating basis. Use a matching reviewed curve.");
  }
  const pts = data.points;
  // Equivalent temperature units may leave a fractional ULP when converted to kelvin.
  const exactAt = pts.findIndex((p) => Math.abs(p.sourceEnteringTemperature.value - at.source_entering_k) <= 1e-9);
  const upper = exactAt >= 0 ? exactAt : pts.findIndex((p) => p.sourceEnteringTemperature.value > at.source_entering_k);
  if (upper < 0 || (exactAt < 0 && upper === 0)) {
    return invalid("Source entering water temperature is outside the saved rating points. The curve is not extrapolated.");
  }
  const hi = pts[upper]!;
  const exact = exactAt >= 0;
  const lo = exact ? hi : pts[upper - 1]!;
  const t = exact ? hi.sourceEnteringTemperature.value : at.source_entering_k;
  const coords = new Array<number>(AXIS_KEYS.length);
  coords[data.axisIndex.sourceEnteringTemperature] = t;
  for (const key of BASIS_KEYS) coords[data.axisIndex[key]] = basis[key].value;
  const capacityW = evaluatePerformanceCurve(data.capacity, coords);
  const cop = evaluatePerformanceCurve(data.cop, coords);
  if (capacityW === null || cop === null || !(capacityW > 0) || !(cop > 0)) {
    return invalid("The saved rating curves give no positive capacity and COP at this point.");
  }
  const fraction = exact ? 0 : (t - lo.sourceEnteringTemperature.value) / (hi.sourceEnteringTemperature.value - lo.sourceEnteringTemperature.value);
  return {
    ok: true as const,
    method: exact ? ("rating_point" as const) : ("interpolated" as const),
    lower: lo,
    upper: hi,
    fraction,
    capacityW,
    cop,
    inputW: capacityW / cop,
  };
}

type RatingDetail =
  | ReturnType<typeof invalid>
  | (Extract<ReturnType<typeof evaluate>, { ok: true }> & {
      readonly modelId: string;
      readonly revision: ModelState["revision"];
      readonly partId: string;
      readonly typeId: string;
      readonly typeVersion: number;
      readonly sourceRef: string;
      readonly curveRefs: ReadCurve["curveRefs"];
      readonly curveDigest: string;
      readonly conditions: RatingBasis;
      readonly sourceEnteringTemperature: { readonly kind: "temperature"; readonly value: number };
    });

export const heatPumpHeatingPointCalc = defineCalc<typeof inputs, RatingDetail>({
  id: "mech.heat_pump_heating_point",
  version: "1.0.0",
  domain: "mechanical",
  title: "Heat pump full-load heating rating point",
  summary:
    "Read one saved mechanical part's water-to-water heating rating curves (shared performance curves `heating_capacity` and `heating_cop`). At the fixed rated water flows and load-side leaving temperature, report an exact or interpolated capacity and COP. Never extrapolates or uses a constant COP.",
  codeFamily: null,
  needsModel: true,
  modelKinds: ["part", "part_type"],
  input: inputs,
  example: EXAMPLE,
  run: (at, ctx) => {
    const refuse = (reason: string) => ({
      values: [],
      steps: [],
      issues: [{ severity: "error", message: reason, cite: [METHOD] }] as CalcIssue[],
      detail: invalid(reason),
    });
    if (!ctx.model) return refuse("A saved model is required to read the heat pump rating points.");
    const data = readCurve(ctx.model, at.part_id);
    if (!data.ok) return refuse(data.reason);
    const op = evaluate(data, at);
    if (!op.ok) return refuse(op.reason);
    const cite = [METHOD, methodCite(data.sourceRef, "Authored rating points", "Source reference supplied by the equipment type author.")];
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
      steps: [
        {
          label: "Source water operating point",
          detail:
            op.method === "rating_point"
              ? `${atC} °C, exact authored rating point.`
              : `${atC} °C, linearly interpolated from the ${lowerC} and ${upperC} °C rating points.`,
          cite,
        },
      ],
      issues: [{ severity: "info", message: LIMIT, cite }],
      detail: {
        ...op,
        modelId: ctx.model.modelId,
        revision: ctx.model.revision,
        partId: data.partId,
        typeId: data.typeId,
        typeVersion: data.typeVersion,
        sourceRef: data.sourceRef,
        curveRefs: data.curveRefs,
        curveDigest: data.curveDigest,
        conditions: data.conditions,
        sourceEnteringTemperature: { kind: "temperature" as const, value: at.source_entering_k },
      },
    };
  },
});

export const HEAT_PUMP_HEATING_CHART_ID = "mechanical.heat_pump_heating_points";
export const HEAT_PUMP_HEATING_CHART: ChartKind = {
  id: HEAT_PUMP_HEATING_CHART_ID,
  label: "Heat pump heating rating points",
  evaluate(model, params) {
    const axis = params.display;
    if (typeof params.partId !== "string" || (axis !== "capacity" && axis !== "cop")) {
      return { reason: "Select one equipment part and heating capacity or COP." };
    }
    const data = readCurve(model, params.partId);
    if (!data.ok) return { reason: data.reason };
    const celsius = (k: number) => convert(k, "K", "degC");
    const points = data.points.map((p) => ({
      x: celsius(p.sourceEnteringTemperature.value),
      y: axis === "capacity" ? p.heatingCapacity.value / 1000 : p.cop.value,
    }));
    const xMin = points[0]!.x;
    const xMax = points[points.length - 1]!.x;
    const yMax = Math.max(...points.map((p) => p.y));
    return {
      title: `${data.mark} water-to-water heating ratings — ${axis === "capacity" ? "capacity" : "COP"}`,
      x: { label: "Source entering water (°C)", min: xMin, max: xMax, step: (xMax - xMin) / 4 },
      y: { label: axis === "capacity" ? "Heating capacity (kW)" : "Heating COP", min: 0, max: yMax * 1.1, step: yMax / 4 },
      series: [{ id: "authored-ratings", label: "Authored rating points", points, emphasis: true }],
      markers: points.map((p) => ({ at: p, label: String(Number(p.y.toFixed(3))) })),
      note: `Source: ${data.sourceRef}. ${celsius(data.conditions.loadLeavingTemperature.value)} °C load leaving water. Rated flows only. No extrapolation.`,
    };
  },
};
