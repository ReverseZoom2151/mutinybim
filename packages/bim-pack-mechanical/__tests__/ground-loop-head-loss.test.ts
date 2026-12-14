/**
 * @jest-environment node
 *
 * #29 (first step): a borefield's glycol loop head loss, and the bore part a
 * borefield is made of. The fluid's density and viscosity are values the
 * person gives with their source; nothing is assumed, and with no allowable
 * head the loss is reported "not checked", never a pass.
 *
 * Hand checks (Darcy–Weisbach; Colebrook when turbulent, 64/Re when laminar):
 * - 12 gpm over 2 bores 375 ft deep, 1.3" ID, 1040 kg/m³, 8 mPa·s:
 *   6 gpm a bore, 1.450 ft/s, Re 1898 (laminar), f 0.03373, 750 ft circuit,
 *   7.632 ft.
 * - 20 gpm over 2 bores 400 ft deep, 1.25" ID, 1030 kg/m³, 3 mPa·s, plus
 *   100 ft of 2" ID header: bore 2.614 ft/s, Re 8686, 26.214 ft; header
 *   1.177 ft; loop 27.392 ft, 12.231 psi.
 */
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { builtinPartType } from "@permitzip/bim-kernel";

const registry = builtinCalcRegistry();
const fluid = (over: Record<string, unknown> = {}) => ({ glycol: "propylene_glycol", concentration_pct: 35, fluid_temp_f: -10, density_kg_m3: 1040, viscosity_mpa_s: 8, source: "synthetic test values", ...over });

function run(inputs: Record<string, unknown>) {
  const r = registry.run({ calc: "mech.ground_loop_head_loss", inputs, state: "VA" });
  if (!r.ok) throw new Error(r.reason);
  const values = Object.fromEntries(r.run.values.map((v) => [v.key, v.value]));
  return { run: r.run, values };
}

describe("#29 ground loop head loss (mech.ground_loop_head_loss)", () => {
  it("laminar bores in parallel: each bore takes its share, the circuit is twice the depth, and the loss is reported but not checked without an allowable head", () => {
    const { run: r, values } = run({ fluid: fluid(), flow_gpm: 12, bores: 2, bore_depth_ft: 375, u_bend_id_in: 1.3, roughness_mm: 0.0015 });
    expect(values["density_kg_m3"]).toBe(1040);
    expect(values["flow_per_bore_gpm"]).toBe(6);
    expect(values["bore_velocity_fps"]).toBeCloseTo(1.45, 2);
    expect(values["bore_reynolds"]).toBe(1898);
    expect(values["bore_flow_regime"]).toBe("laminar");
    expect(values["total_head_ft"]).toBeCloseTo(7.632, 2);
    expect(values["head_check"]).toBe("not checked");
    expect(values["allowable_head_ft"]).toBeNull();
    expect(r.issues.map((i) => i.severity)).toEqual(expect.arrayContaining(["warning", "info"]));
    // Every loss value names the fluid's source.
    const total = r.values.find((v) => v.key === "total_head_ft");
    expect(total?.cite.some((c) => c.text.includes("synthetic test values"))).toBe(true);
  });

  it("turbulent bores plus a header: Colebrook, the header carries the whole flow, and the check says within or over", () => {
    const base = { fluid: fluid({ density_kg_m3: 1030, viscosity_mpa_s: 3 }), flow_gpm: 20, bores: 2, bore_depth_ft: 400, u_bend_id_in: 1.25, roughness_mm: 0.0015, header_length_ft: 100, header_id_in: 2 };
    const within = run({ ...base, allowable_head_ft: 30 });
    expect(within.values["bore_flow_regime"]).toBe("turbulent");
    expect(within.values["bore_head_ft"]).toBeCloseTo(26.214, 2);
    expect(within.values["header_head_ft"]).toBeCloseTo(1.177, 2);
    expect(within.values["total_head_ft"]).toBeCloseTo(27.392, 2);
    expect(within.values["total_psi"]).toBeCloseTo(12.231, 2);
    expect(within.values["head_check"]).toBe("within");
    const over = run({ ...base, allowable_head_ft: 25 });
    expect(over.values["head_check"]).toBe("over");
    expect(over.run.issues.find((i) => i.severity === "error")?.message).toMatch(/more than the 25 ft allowed/);
  });

  it("refuses a fluid with no source, a glycol at 0 %, and a header length without its diameter", () => {
    const base = { flow_gpm: 12, bores: 2, bore_depth_ft: 375, u_bend_id_in: 1.3, roughness_mm: 0.0015 };
    const { source: _s, ...noSource } = fluid();
    expect(registry.run({ calc: "mech.ground_loop_head_loss", inputs: { ...base, fluid: noSource }, state: "VA" }).ok).toBe(false);
    expect(registry.run({ calc: "mech.ground_loop_head_loss", inputs: { ...base, fluid: fluid({ concentration_pct: 0 }) }, state: "VA" }).ok).toBe(false);
    expect(registry.run({ calc: "mech.ground_loop_head_loss", inputs: { ...base, fluid: fluid(), header_length_ft: 50 }, state: "VA" }).ok).toBe(false);
    // A fluid temperature below 0 °F is a value, not an error.
    expect(registry.run({ calc: "mech.ground_loop_head_loss", inputs: { ...base, fluid: fluid({ fluid_temp_f: -27.4 }) }, state: "VA" }).ok).toBe(true);
  });
});

describe("#29 the ground loop bore part", () => {
  it("is a starter type drawn as a cylinder from its top down to its depth, with loop supply and return at the top", () => {
    const def = builtinPartType("builtin:ground-bore-u@1")?.definition;
    if (!def) throw new Error("no ground bore starter");
    expect(def.category).toBe("mechanical_equipment");
    expect(def.instanceParams.map((p) => p.name)).toEqual(expect.arrayContaining(["bore_depth", "borefield", "bore_count", "bore_spacing", "fluid_temp_f"]));
    expect(def.geometry).toEqual([{ kind: "cylinder", center: [0, 0, { param: "bore_depth", scale: -0.5 }], radius: { param: "bore_diameter", scale: 0.5 }, height: { param: "bore_depth" }, axis: "z" }]);
    expect(def.connectors.map((c) => [c.id, c.domain, c.systemKind, c.flowDirection])).toEqual([
      ["supply", "pipe", "geothermal_supply", "in"],
      ["return", "pipe", "geothermal_return", "out"],
    ]);
  });
});
