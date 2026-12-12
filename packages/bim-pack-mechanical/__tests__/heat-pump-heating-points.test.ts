/** @jest-environment node */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import {
  executeCommand,
  DEFAULT_SETTINGS,
  withUpgradePolicy,
  type Command,
  type LookupPerformanceCurveND,
  type ModelState,
  type PartTypeDefinition,
  type Revision,
} from "@permitzip/bim-kernel";
import { HEAT_PUMP_HEATING_CHART } from "../src/calc/mechanical/heat-pump-heating-points";

const MECHANICAL_RATING = "mech.heat_pump_heating_point";
const temps = [273.15, 283.15, 293.15];
const axes = (sourceTemps: number[] = temps): LookupPerformanceCurveND["axes"] => [
  { variable: "source_entering_temperature", unit: "K", values: sourceTemps },
  { variable: "load_leaving_temperature", unit: "K", values: [308.15] },
  { variable: "source_liquid_flow", unit: "m3/s", values: [0.0007] },
  { variable: "load_liquid_flow", unit: "m3/s", values: [0.0009] },
];
const capacityCurve = (values = [10_000, 14_000, 18_000], ax = axes()): LookupPerformanceCurveND => ({
  kind: "table_lookup_nd", axes: ax, dependentVar: "heating_capacity", dependentUnit: "W", values,
});
const copCurve = (values = [2.4, 3.2, 4], ax = axes()): LookupPerformanceCurveND => ({
  kind: "table_lookup_nd", axes: ax, dependentVar: "cop", dependentUnit: "1", values,
});
const context = { part_id: "hp1", source_entering_k: 278.15, source_flow_m3_s: 0.0007, load_flow_m3_s: 0.0009, load_leaving_k: 308.15 };

type Curves = PartTypeDefinition["curves"];

function run1(model: ModelState, command: Command): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw Error(r.error.message);
  return r.model;
}

function modelWith(curves: Curves | null = { heating_capacity: capacityCurve(), heating_cop: copCurve() }, source: string | null = "fixture-r1", extra: Command[] = []): ModelState {
  const def: PartTypeDefinition = {
    familyName: "Synthetic water-to-water heat pump", typeName: "Rating points", category: "mechanical_equipment",
    typeParams: [{ name: "nominal_cop", label: "Nominal COP", kind: "number" }, ...(source === null ? [] : [{ name: "rating_source", label: "Rating source", kind: "text" as const }])],
    typeValues: { nominal_cop: 3, ...(source === null ? {} : { rating_source: source }) },
    ...(curves === null ? {} : { curves }),
    instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 400], size: [800, 700, 800] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [800, 700] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "synthetic-rating-v1" },
  };
  let model: ModelState = { modelId: "rating-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ...extra,
    { type: "place_part", partId: "hp1", typeId: "hp-type", partType: def, levelId: "L1", position: { x: 0, y: 0 }, mark: "HP-1" },
  ] as Command[]) model = run1(model, command);
  return model;
}

function run(model: ModelState, override: Partial<typeof context> = {}) {
  const r = builtinCalcRegistry().run({ calc: MECHANICAL_RATING, model, inputs: { ...context, ...override } });
  if (!r.ok) throw Error(r.reason);
  return r.run;
}

it.each([[278.15, 12, 2.8, 273.15, 283.15], [288.15, 16, 3.6, 283.15, 293.15], [283.15, 14, 3.2, 283.15, 283.15], [273.15 - 2e-13, 10, 2.4, 273.15, 273.15]])(
  "reads the shared performance curves at %f K without using a single COP", (at, capacity, cop, lo, hi) => {
    const result = run(modelWith(), { source_entering_k: at });
    const values = Object.fromEntries(result.values.map((x) => [x.key, x.value]));
    expect(values.heating_capacity_kw).toBeCloseTo(capacity);
    expect(values.cop).toBeCloseTo(cop);
    expect(values.equipment_input_kw).toBeCloseTo(capacity / cop);
    expect(result.detail).toMatchObject({ ok: true, modelId: "rating-test", partId: "hp1", typeId: "hp-type", sourceRef: "fixture-r1",
      curveRefs: { capacity: "inline", cop: "inline" },
      method: lo === hi ? "rating_point" : "interpolated", curveDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      lower: { sourceEnteringTemperature: { value: lo } }, upper: { sourceEnteringTemperature: { value: hi } } });
  });

it("reads curves kept in the model's shared performance curve library by key, in any axis order", () => {
  const reordered = [axes()[2]!, axes()[0]!, axes()[3]!, axes()[1]!];
  const model = modelWith({ heating_capacity: "hp-cap", heating_cop: "hp-cop" }, "fixture-r1", [
    { type: "upsert_performance_curve", key: "hp-cap", curve: capacityCurve(undefined, reordered) },
    { type: "upsert_performance_curve", key: "hp-cop", curve: copCurve(undefined, reordered) },
  ] as Command[]);
  const result = run(model);
  expect(Object.fromEntries(result.values.map((x) => [x.key, x.value]))).toMatchObject({ heating_capacity_kw: expect.closeTo(12), cop: expect.closeTo(2.8) });
  expect(result.detail).toMatchObject({ curveRefs: { capacity: 'model curve "hp-cap"', cop: 'model curve "hp-cop"' } });
});

it.each([
  [{ source_entering_k: 268.15 }, /not extrapolated/], [{ source_entering_k: 298.15 }, /not extrapolated/],
  [{ source_flow_m3_s: 0.0006 }, /outside the saved rating basis/], [{ load_flow_m3_s: 0.001 }, /outside the saved rating basis/],
  [{ load_leaving_k: 318.15 }, /outside the saved rating basis/], [{ part_id: "wrong" }, /Pick a saved mechanical part/],
] as const)("refuses unsupported operating points without capacity or input values", (override, message) => {
  const result = run(modelWith(), override);
  expect(result.values).toEqual([]);
  expect(result.detail).toMatchObject({ ok: false, reason: expect.stringMatching(message) });
});

it.each([
  ["no curves, only a nominal COP", null, "fixture-r1", /No constant COP/],
  ["only a capacity curve", { heating_capacity: capacityCurve() }, "fixture-r1", /No constant COP/],
  ["no rating source", undefined, null, /rating_source/],
  ["a 1D curve without the rating basis", { heating_capacity: { kind: "table_lookup", independentVar: "source_entering_temperature", dependentVar: "heating_capacity", points: [{ x: 273.15, y: 10_000 }, { x: 283.15, y: 14_000 }] }, heating_cop: copCurve() }, "fixture-r1", /table lookup over the four rating axes/],
  ["capacity in the wrong unit", { heating_capacity: { ...capacityCurve(), dependentUnit: "kW" }, heating_cop: copCurve() }, "fixture-r1", /in W/],
  ["a missing axis", { heating_capacity: capacityCurve([10_000, 14_000, 18_000], axes().slice(0, 3)), heating_cop: copCurve() }, "fixture-r1", /four rating axes/],
  ["mismatched temperatures", { heating_capacity: capacityCurve(undefined, axes([273.15, 280.15, 293.15])), heating_cop: copCurve() }, "fixture-r1", /share the same "source_entering_temperature"/],
  ["a zero COP", { heating_capacity: capacityCurve(), heating_cop: copCurve([0, 3.2, 4]) }, "fixture-r1", /positive heating capacity and COP/],
  ["a varying rating basis", { heating_capacity: capacityCurve([1, 2, 3, 4, 5, 6], [axes()[0]!, { ...axes()[1]!, values: [308.15, 318.15] }, axes()[2]!, axes()[3]!]),
    heating_cop: copCurve([1, 2, 3, 4, 5, 6], [axes()[0]!, { ...axes()[1]!, values: [308.15, 318.15] }, axes()[2]!, axes()[3]!]) }, "fixture-r1", /one fixed rating value/],
  ["a cubic axis", { heating_capacity: capacityCurve(undefined, [{ ...axes()[0]!, interpolation: "cubic" }, ...axes().slice(1)]), heating_cop: copCurve() }, "fixture-r1", /straight-line/],
] as const)("refuses %s", (_label, curves, source, message) => {
  const result = run(modelWith(curves === undefined ? { heating_capacity: capacityCurve(), heating_cop: copCurve() } : (curves as Curves | null), source));
  expect(result.values).toEqual([]);
  expect(result.detail).toMatchObject({ ok: false, reason: expect.stringMatching(message) });
});

it("uses the same saved curves for the live chart and changes their digest and values when the shared curve and source change", () => {
  const model = modelWith({ heating_capacity: "hp-cap", heating_cop: "hp-cop" }, "fixture-r1", [
    { type: "upsert_performance_curve", key: "hp-cap", curve: capacityCurve() },
    { type: "upsert_performance_curve", key: "hp-cop", curve: copCurve() },
  ] as Command[]);
  const plot = (m: ModelState) => HEAT_PUMP_HEATING_CHART.evaluate(m, { partId: "hp1", display: "cop" });
  const seriesOf = (r: ReturnType<typeof plot>) => ("series" in r ? r.series[0]!.points.map((p) => ({ x: Number(p.x.toFixed(6)), y: p.y })) : r);
  expect(seriesOf(plot(model))).toEqual([{ x: 0, y: 2.4 }, { x: 10, y: 3.2 }, { x: 20, y: 4 }]);
  let updated = run1(model, { type: "upsert_performance_curve", key: "hp-cop", curve: copCurve([2.4, 3.6, 4]) } as Command);
  updated = run1(updated, { type: "set_parameters", id: "hp1", scope: "type", values: { rating_source: "fixture-r2" } });
  expect(seriesOf(plot(updated))).toEqual([{ x: 0, y: 2.4 }, { x: 10, y: 3.6 }, { x: 20, y: 4 }]);
  const before = run(model).detail as { curveDigest: string };
  const after = run(updated).detail;
  expect(after).toMatchObject({ sourceRef: "fixture-r2", cop: expect.closeTo(3) });
  expect(after).not.toMatchObject({ curveDigest: before.curveDigest });
  expect(plot(modelWith(null))).toMatchObject({ reason: expect.stringMatching(/No constant COP/) });
});
