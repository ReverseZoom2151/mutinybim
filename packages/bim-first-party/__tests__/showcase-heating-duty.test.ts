/**
 * @jest-environment node
 *
 * Sheet M-301: the winter heating duty of 201 Conference and the heat pump
 * input it needs, worked at seed time by mech.space_heating_load and
 * mech.heat_pump_electrical from the Showcase's own envelope, infiltration,
 * outdoor air and winter design day (mech.building_envelope_summary).
 */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { HEATING_DUTY_SPACE, showcaseHeatingDuty, showcaseHeatingDutyNote } from "../src/seed/showcase-heating-duty";

const model = createShowcaseDemoModel();
const note = JSON.stringify(model.elements["note-m301-heating-duty"]);
const registry = builtinCalcRegistry();

function value(calc: string, inputs: unknown, key: string): number {
  const result = registry.run({ calc, inputs, model });
  if (!result.ok) throw new Error(result.reason);
  const v = result.run.values.find((x) => x.key === key)?.value;
  if (typeof v !== "number") throw new Error(`${calc} gave no ${key}`);
  return v;
}

describe("Showcase M-301: winter heating duty from the model", () => {
  it("prints the figures the two calcs work from 201 Conference, never a separate exercise", () => {
    const env = registry.run({ calc: "mech.building_envelope_summary", inputs: { space_ids: ["sp-201"] }, model });
    if (!env.ok) throw new Error(env.reason);
    const detail = env.run.detail as {
      surfaces: { category: string; assemblyName: string; netAreaM2: number; uValueSi: number }[];
      spaceAssumptions: { infiltrationCfm: number; totalOaCfm: number; heatingSetpointF: number }[];
      simulationBasis: { barometricPressureKPa: number };
    };
    const space = detail.spaceAssumptions[0]!;
    const outdoor = -10; // Showcase site, Winter 99.6% Heating DB.
    const cfm = 0.00047194745;
    const room = {
      space: "sp-201", basis: "test", indoor_c: ((space.heatingSetpointF - 32) * 5) / 9, outdoor_c: outdoor,
      surfaces: detail.surfaces.filter((s) => s.category !== "Ground Slab").map((s) => ({ assembly: s.assemblyName, net_area_m2: s.netAreaM2, u_w_m2k: s.uValueSi })),
      air_capacity_j_m3k: ((detail.simulationBasis.barometricPressureKPa * 1000) / (287.05 * (outdoor + 273.15))) * 1006,
      infiltration_m3_s: space.infiltrationCfm * cfm, outdoor_air_m3_s: space.totalOaCfm * cfm,
      erv_effectiveness: 0.7, defrost_bypass_fraction: 0.25,
    };
    const heat = value("mech.space_heating_load", room, "heating_w");
    const kW = value("mech.heat_pump_electrical", { heating_w: heat, cop: 3, fan_w: 90, basis: "test" }, "electrical_kw");
    // By hand: UA 13.33 x 0.22 + 19.65 x 0.23 + 35.6 x 0.17 = 13.50 W/K over 31.1 K = 420 W.
    // Leakage 23 cfm and outdoor air 117.2 cfm at 1,342 J/(m3 K): 453 W and 2,308 W, of which 52.5% is recovered.
    expect(heat).toBeCloseTo(1970, -1);
    expect(kW).toBeCloseTo(0.747, 2);
    expect(note).toContain("201 CONFERENCE");
    expect(note).toContain(`${Math.round(heat).toLocaleString("en-US")} W`);
    expect(note).toContain(`${kW.toFixed(3)} kW`);
    expect(note).not.toContain("SYNTHETIC EXERCISE");
  });

  it("follows the model: more leakage in 201 Conference raises the printed duty", () => {
    const sp = model.elements[HEATING_DUTY_SPACE];
    if (sp?.kind !== "space") throw new Error("missing 201 Conference");
    const leaky = { ...model, elements: { ...model.elements, [HEATING_DUTY_SPACE]: { ...sp, values: { ...sp.values, "mechanical.infiltration_ach": 0.6 } } } };
    const before = showcaseHeatingDuty(model);
    const after = showcaseHeatingDuty(leaky);
    const w = (d: typeof before) => Number(d.heat.values.find((v) => v.key === "heating_w")?.value);
    // Twice the leakage adds the same 453 W again; nothing else moves.
    expect(w(after) - w(before)).toBeCloseTo(453, -1);
    expect(JSON.stringify(showcaseHeatingDutyNote(leaky))).toContain(`${Math.round(w(after)).toLocaleString("en-US")} W`);
    const seeded = showcaseHeatingDutyNote(model);
    if (seeded.type !== "create_text_note") throw new Error("expected a text note");
    expect(note).toContain(JSON.stringify(seeded.paragraphs));
  });
});
