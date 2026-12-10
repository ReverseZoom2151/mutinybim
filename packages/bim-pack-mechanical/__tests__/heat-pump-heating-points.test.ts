/** @jest-environment node */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { executeCommand, DEFAULT_SETTINGS, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type Revision } from "@permitzip/bim-kernel";
import { HEAT_PUMP_HEATING_CHART, HEAT_PUMP_HEATING_POINTS_PARAM } from "../src/calc/mechanical/heat-pump-heating-points";

const MECHANICAL_RATING = "mech.heat_pump_heating_point";
const q = (kind: string, value: number) => ({ kind, value });
const points = [[273.15, 10_000, 2.4], [283.15, 14_000, 3.2], [293.15, 18_000, 4]].map(([k, w, cop]) => ({
  sourceEnteringTemperature: q("temperature", k!), heatingCapacity: q("thermal_power", w!), cop: q("ratio", cop!),
}));
const curve = { model: "water-to-water-full-load-heating-v1", sourceRef: "fixture-r1",
  conditions: { sourceLiquidFlow: q("flow_liquid", 0.0007), loadLiquidFlow: q("flow_liquid", 0.0009), loadLeavingTemperature: q("temperature", 308.15) }, points };
const context = { part_id: "hp1", source_entering_k: 278.15, source_flow_m3_s: 0.0007, load_flow_m3_s: 0.0009, load_leaving_k: 308.15 };

function modelWithCurve(raw: string | null = JSON.stringify(curve)): ModelState {
  const def: PartTypeDefinition = {
    familyName: "Synthetic water-to-water heat pump", typeName: "Rating points", category: "mechanical_equipment",
    typeParams: raw === null ? [{ name: "nominal_cop", label: "Nominal COP", kind: "number" }] :
      [{ name: HEAT_PUMP_HEATING_POINTS_PARAM, kind: "text", label: "Authored heating rating points", maxLength: 10_000 }],
    typeValues: raw === null ? { nominal_cop: 3 } : { [HEAT_PUMP_HEATING_POINTS_PARAM]: raw },
    instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 400], size: [800, 700, 800] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [800, 700] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "synthetic-rating-v1" },
  };
  let model: ModelState = { modelId: "rating-test", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const commands: Command[] = [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }, {
    type: "place_part", partId: "hp1", typeId: "hp-type", partType: def, levelId: "L1", position: { x: 0, y: 0 }, mark: "HP-1",
  }];
  for (const command of commands) {
    const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!r.ok) throw Error(r.error.message);
    model = r.model;
  }
  return model;
}
function run(model: ModelState, override: Partial<typeof context> = {}) {
  const r = builtinCalcRegistry().run({ calc: MECHANICAL_RATING, model, inputs: { ...context, ...override } });
  if (!r.ok) throw Error(r.reason);
  return r.run;
}

it.each([[278.15, 12, 2.8, 273.15, 283.15], [288.15, 16, 3.6, 283.15, 293.15], [283.15, 14, 3.2, 283.15, 283.15], [273.15 - 2e-13, 10, 2.4, 273.15, 273.15]])(
  "reads the native curve at %f K without using a single COP", (at, capacity, cop, lo, hi) => {
    const result = run(modelWithCurve(), { source_entering_k: at });
    const values = Object.fromEntries(result.values.map((x) => [x.key, x.value]));
    expect(values.heating_capacity_kw).toBeCloseTo(capacity);
    expect(values.cop).toBeCloseTo(cop);
    expect(values.equipment_input_kw).toBeCloseTo(capacity / cop);
    expect(result.detail).toMatchObject({ ok: true, modelId: "rating-test", partId: "hp1", typeId: "hp-type", sourceRef: "fixture-r1",
      method: lo === hi ? "rating_point" : "interpolated", curveDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      lower: { sourceEnteringTemperature: { value: lo } }, upper: { sourceEnteringTemperature: { value: hi } } });
  });

it.each([
  [{ source_entering_k: 268.15 }, /not extrapolated/], [{ source_entering_k: 298.15 }, /not extrapolated/],
  [{ source_flow_m3_s: 0.0006 }, /outside the saved rating basis/], [{ load_flow_m3_s: 0.001 }, /outside the saved rating basis/],
  [{ load_leaving_k: 318.15 }, /outside the saved rating basis/], [{ part_id: "wrong" }, /Pick a saved mechanical part/],
] as const)("refuses unsupported operating points without capacity or input values", (override, message) => {
  const result = run(modelWithCurve(), override);
  expect(result.values).toEqual([]);
  expect(result.detail).toMatchObject({ ok: false, reason: expect.stringMatching(message) });
});

it.each([
  [null, /No constant COP/], ["text", /not readable JSON/], [JSON.stringify({ ...curve, points: [points[0], points[0]] }), /strictly increasing/],
  [JSON.stringify({ ...curve, points: [{ ...points[0], heatingCapacity: q("power", 10_000) }, points[1]] }), /invalid/],
  [JSON.stringify({ ...curve, points: [{ ...points[0], cop: q("ratio", 0) }, points[1]] }), /invalid/],
] as const)("refuses missing, ambiguous or incorrectly typed rating curves", (raw, message) => {
  const result = run(modelWithCurve(raw));
  expect(result.values).toEqual([]);
  expect(result.detail).toMatchObject({ ok: false, reason: expect.stringMatching(message) });
});

it("uses the same saved ratings for the live chart and changes their digest and values with a type revision", () => {
  const model = modelWithCurve();
  const plot = (m: ModelState) => HEAT_PUMP_HEATING_CHART.evaluate(m, { partId: "hp1", display: "cop" });
  expect(plot(model)).toMatchObject({ series: [{ points: [{ x: 0, y: 2.4 }, { x: 10, y: 3.2 }, { x: 20, y: 4 }] }] });
  const updated = { ...curve, sourceRef: "fixture-r2", points: [points[0], { ...points[1], cop: q("ratio", 3.6) }, points[2]] };
  const update = withUpgradePolicy(() => true, () => executeCommand(model, { type: "set_parameters", id: "hp1", scope: "type", values: {
    [HEAT_PUMP_HEATING_POINTS_PARAM]: JSON.stringify(updated),
  } }));
  if (!update.ok) throw Error(update.error.message);
  expect(plot(update.model)).toMatchObject({ series: [{ points: [{ x: 0, y: 2.4 }, { x: 10, y: 3.6 }, { x: 20, y: 4 }] }] });
  const before = run(model).detail as { curveDigest: string };
  const after = run(update.model).detail;
  expect(after).toMatchObject({ sourceRef: "fixture-r2", cop: 3 });
  expect(after).not.toMatchObject({ curveDigest: before.curveDigest });
  expect(plot(modelWithCurve(null))).toMatchObject({ reason: expect.stringMatching(/No constant COP/) });
});
