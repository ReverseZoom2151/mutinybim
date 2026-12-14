/**
 * @jest-environment node
 *
 * The lateral calcs on the calc point, through the real registry
 * (`runPackCalc`) with the first-party set in force:
 * `struct.asce7_seismic_base_shear`, `struct.asce7_wind_mwfrs_directional`,
 * `struct.diaphragm_shear` and `struct.shear_wall_unit_shear`. Each case is
 * worked by hand in its comment; the inputs are synthetic textbook-style
 * numbers, not a project's. Coefficients are given with a source, as the
 * calcs require; a missing source or input is refused, and a missing
 * optional input leaves its value null ("not checked"), never zero.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";

const SET = PackSet.create([...installedFirstPartyPacks()]);
const SRC = "synthetic test value";
const s = (value: number) => ({ value, source: SRC });

type Run = Extract<ReturnType<typeof runPackCalc>, { ok: true }>["run"];
function run(calc: string, inputs: unknown): Run {
  const r = runPackCalc(SET, { calc, inputs });
  if (!r.ok) throw new Error(r.reason);
  return r.run;
}
function refused(calc: string, inputs: unknown): string {
  const r = runPackCalc(SET, { calc, inputs });
  if (r.ok) throw new Error(`${calc} ran on inputs it should refuse`);
  return r.reason;
}
const value = (r: Run, key: string) => r.values.find((v) => v.key === key)?.value;
const unit = (r: Run, key: string) => r.values.find((v) => v.key === key)?.unit;

describe("struct.asce7_seismic_base_shear (ASCE 7-22 §12.8)", () => {
  const BASE = { sds_g: s(1.0), sd1_g: s(0.6), s1_g: s(0.5), tl_s: s(8), r: s(8), ie: s(1.0), hn_ft: 60, ct: s(0.02), x: s(0.75), w_kip: 2000 };

  it("Eq. 12.8-2 governs: hand check", () => {
    // Ta = 0.02 × 60^0.75 = 0.02 × 21.558 = 0.43116 s (T = Ta, no computed period).
    // Cs = SDS/(R/Ie) = 1.0/8 = 0.125. Upper (T ≤ TL = 8 s): SD1/(T·R/Ie) = 0.6/(0.43116 × 8) = 0.17395.
    // Lower: max(0.044 × 1.0 × 1.0, 0.01) = 0.044; S1 = 0.5 < 0.6g so Eq. 12.8-6 does not apply.
    // Cs = 0.125, V = 0.125 × 2000 = 250 kip.
    const r = run("struct.asce7_seismic_base_shear", BASE);
    expect(value(r, "ta")).toBeCloseTo(0.4312, 4);
    expect(value(r, "cs_eq_12_8_2")).toBe(0.125);
    expect(value(r, "cs_max")).toBeCloseTo(0.17395, 5);
    expect(value(r, "cs_min")).toBe(0.044);
    expect(value(r, "cs_min_s1")).toBe("not applicable (S1 < 0.6g)");
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-2");
    expect([value(r, "base_shear"), unit(r, "base_shear")]).toEqual([250, "kip"]);
    expect(r.values.find((v) => v.key === "base_shear")?.cite[0]?.text).toBe("ASCE 7-22 §12.8.1, Eq. 12.8-1: seismic base shear V = Cs·W");
    // Every coefficient is cited back with the source it was given with.
    expect(r.citations.some((c) => c.detail === "R = 8" && c.clause === SRC)).toBe(true);
    expect(r.issues.some((i) => i.message.startsWith("Needs licensed review"))).toBe(true);
  });

  it("the period limit governs (Eq. 12.8-3) for a taller building: hand check", () => {
    // hn = 200 ft: Ta = 0.02 × 200^0.75 = 0.02 × 53.183 = 1.06366 s; SD1/(T·R/Ie) = 0.6/(1.06366 × 8) = 0.070511 < 0.125.
    // V = 0.070511 × 2000 = 141.02 kip.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, hn_ft: 200 });
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-3");
    expect(value(r, "cs")).toBeCloseTo(0.070511, 5);
    expect(value(r, "base_shear")).toBeCloseTo(141.02, 2);
  });

  it("beyond TL the long-period limit (Eq. 12.8-4) governs: hand check", () => {
    // TL = 1 s < T = 1.06366 s: SD1·TL/(T²·R/Ie) = 0.6 × 1/(1.06366² × 8) = 0.066291.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, hn_ft: 200, tl_s: s(1) });
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-4");
    expect(value(r, "cs")).toBeCloseTo(0.066291, 5);
  });

  it("the minimum (Eq. 12.8-5) governs when the period limit falls below it: hand check", () => {
    // SD1 = 0.2, hn = 200: upper limit 0.2/(1.06366 × 8) = 0.023504 < 0.044·SDS·Ie = 0.044, so Cs = 0.044, V = 88 kip.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, sd1_g: s(0.2), hn_ft: 200 });
    expect(value(r, "cs_max")).toBeCloseTo(0.023504, 5);
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-5");
    expect(value(r, "cs")).toBe(0.044);
    expect(value(r, "base_shear")).toBe(88);
  });

  it("the S1 floor (Eq. 12.8-6) governs where S1 ≥ 0.6g: hand check", () => {
    // S1 = 0.75g: 0.5 × 0.75/8 = 0.046875 > 0.044. V = 0.046875 × 2000 = 93.75 kip.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, sd1_g: s(0.2), hn_ft: 200, s1_g: s(0.75) });
    expect(value(r, "cs_governs")).toBe("Eq. 12.8-6");
    expect(value(r, "cs")).toBe(0.046875);
    expect(value(r, "base_shear")).toBe(93.75);
  });

  it("a computed period is capped at Cu·Ta", () => {
    // Cu·Ta = 1.4 × 0.43116 = 0.60363 s < the computed 1.0 s, so T = 0.60363 s.
    const r = run("struct.asce7_seismic_base_shear", { ...BASE, t_computed_s: 1.0, cu: s(1.4) });
    expect(value(r, "t")).toBeCloseTo(0.6036, 4);
    const below = run("struct.asce7_seismic_base_shear", { ...BASE, t_computed_s: 0.5, cu: s(1.4) });
    expect(value(below, "t")).toBe(0.5);
  });

  it("without S1 the S1 floor is not checked: null and a warning, never a pass", () => {
    const { s1_g: _drop, ...noS1 } = BASE;
    const r = run("struct.asce7_seismic_base_shear", noS1);
    expect(value(r, "cs_min_s1")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: S1 was not given"))).toBe(true);
  });

  it("refuses missing inputs, a coefficient with no source, and a computed period without Cu", () => {
    const { w_kip: _w, ...noWeight } = BASE;
    expect(refused("struct.asce7_seismic_base_shear", noWeight)).toContain("w_kip");
    expect(refused("struct.asce7_seismic_base_shear", { ...BASE, r: 8 })).toContain("r");
    expect(refused("struct.asce7_seismic_base_shear", { ...BASE, r: { value: 8, source: "" } })).toContain("Say where this value came from");
    expect(refused("struct.asce7_seismic_base_shear", { ...BASE, t_computed_s: 1.0 })).toContain("needs Cu");
  });
});

describe("struct.asce7_wind_mwfrs_directional (ASCE 7-22 Ch. 27)", () => {
  const BASE = {
    v_mph: s(115),
    kd: s(0.85),
    kzt: s(1),
    ke: s(1),
    g: s(0.85),
    h_ft: 30,
    kh: s(0.98),
    heights: [{ z_ft: 15, kz: s(0.85) }],
    gcpi: s(0.18),
    surfaces: [
      { name: "Windward wall", cp: s(0.8), at: "z" },
      { name: "Leeward wall", cp: s(-0.5), at: "h" },
    ],
  };

  it("velocity and design pressures: hand check", () => {
    // qh = 0.00256 × 0.98 × 1 × 1 × 115² = 33.179 psf; qz(15 ft) = 0.00256 × 0.85 × 115² = 28.778 psf.
    // Internal: qh·Kd·GCpi = 33.179 × 0.85 × 0.18 = 5.0764 psf.
    // Windward at 15 ft: 28.778 × 0.85 × 0.85 × 0.8 = 16.633; net 16.633 − 5.076 = 11.557 and 16.633 + 5.076 = 21.710.
    // Leeward at h: 33.179 × 0.7225 × (−0.5) = −11.986; net −17.062 and −6.910.
    const r = run("struct.asce7_wind_mwfrs_directional", BASE);
    expect([value(r, "qh"), unit(r, "qh")]).toEqual([33.18, "psf"]);
    expect(value(r, "qz_1")).toBe(28.78);
    expect(value(r, "pe_windward_wall_15ft")).toBe(16.63);
    expect(value(r, "p_windward_wall_15ft_pos_gcpi")).toBe(11.56);
    expect(value(r, "p_windward_wall_15ft_neg_gcpi")).toBe(21.71);
    expect(value(r, "pe_leeward_wall_30ft")).toBe(-11.99);
    expect(value(r, "p_leeward_wall_30ft_pos_gcpi")).toBe(-17.06);
    expect(value(r, "p_leeward_wall_30ft_neg_gcpi")).toBe(-6.91);
    // The windward wall is also evaluated at h, with qh.
    expect(value(r, "pe_windward_wall_30ft")).toBe(19.18);
    expect(r.values.find((v) => v.key === "qh")?.cite[0]?.clause).toBe("§26.10.2, Eq. 26.10-1");
  });

  it("without GCpi the net pressures are null and say not checked; external pressures stand", () => {
    const { gcpi: _g, ...noGcpi } = BASE;
    const r = run("struct.asce7_wind_mwfrs_directional", noGcpi);
    expect(value(r, "pe_leeward_wall_30ft")).toBe(-11.99);
    expect(value(r, "p_leeward_wall_30ft_pos_gcpi")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked: GCpi"))).toBe(true);
  });

  it("refuses a missing factor and a Cp with no source", () => {
    const { kzt: _k, ...noKzt } = BASE;
    expect(refused("struct.asce7_wind_mwfrs_directional", noKzt)).toContain("kzt");
    expect(refused("struct.asce7_wind_mwfrs_directional", { ...BASE, surfaces: [{ name: "Windward wall", cp: 0.8, at: "z" }] })).toContain("surfaces.0.cp");
  });
});

describe("struct.diaphragm_shear", () => {
  it("unit shear and chord force: hand check", () => {
    // F = 24,000 lbf over L = 60 ft: w = 400 plf; R = 12,000 lbf; v = 12,000/30 = 400 plf;
    // M = 400 × 60²/8 = 180,000 lbf·ft; chord = 180,000/30 = 6,000 lbf; 400/530 = 0.755.
    const r = run("struct.diaphragm_shear", { force_lbf: 24000, span_ft: 60, depth_ft: 30, capacity_plf: { value: 530, source: SRC } });
    expect(r.values.map((v) => [v.key, v.value, v.unit])).toEqual([
      ["uniform_load", 400, "plf"],
      ["reaction", 12000, "lbf"],
      ["unit_shear", 400, "plf"],
      ["max_moment", 180000, "lbf.ft"],
      ["chord_force", 6000, "lbf"],
      ["utilisation", 0.755, "ratio"],
    ]);
  });

  it("refuses overflow and preserves a small exceedance in the reported ratio", () => {
    const inputs = { force_lbf: 24000, span_ft: 60, depth_ft: 30 };
    expect(refused("struct.diaphragm_shear", { ...inputs, depth_ft: 1e-310 })).toMatch(/finite numeric range/);
    const over = run("struct.diaphragm_shear", { ...inputs, capacity_plf: s(399.99) });
    expect(value(over, "utilisation")).toBeGreaterThan(1);
    expect(over.issues.some((issue) => issue.severity === "error" && issue.message.includes("exceeds"))).toBe(true);
  });

  it("without a capacity the utilisation is null and not checked; over capacity is an error", () => {
    const r = run("struct.diaphragm_shear", { force_lbf: 24000, span_ft: 60, depth_ft: 30 });
    expect(value(r, "utilisation")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked"))).toBe(true);
    const over = run("struct.diaphragm_shear", { force_lbf: 24000, span_ft: 60, depth_ft: 30, capacity_plf: { value: 300, source: SRC } });
    expect(over.issues.some((i) => i.severity === "error")).toBe(true);
  });

  it("refuses a missing depth", () => {
    expect(refused("struct.diaphragm_shear", { force_lbf: 24000, span_ft: 60 })).toContain("depth_ft");
  });
});

describe("struct.shear_wall_unit_shear", () => {
  const BASE = {
    shear_lbf: 6000,
    height_ft: 9,
    segments: [
      { label: "Wall A", length_ft: 10 },
      { label: "Wall B", length_ft: 5 },
    ],
    holddown_inset_in: 3,
    dead_load_plf: 200,
    dead_load_factor: { value: 0.6, source: SRC },
  };

  it("unit shear, overturning and hold-downs: hand check", () => {
    // v = 6,000/15 = 400 plf. d = L − 2 × 3 in = L − 0.5 ft.
    // Wall A: V = 4,000 lbf; M_OT = 4,000 × 9 = 36,000; M_R = 0.6 × 200 × 10²/2 = 6,000; T = 30,000/9.5 = 3,157.9 lbf.
    // Wall B: V = 2,000 lbf; M_OT = 18,000; M_R = 0.6 × 200 × 5²/2 = 1,500; T = 16,500/4.5 = 3,666.7 lbf.
    const r = run("struct.shear_wall_unit_shear", BASE);
    expect(value(r, "unit_shear")).toBe(400);
    expect([value(r, "segment_1_overturning"), value(r, "segment_1_resisting"), value(r, "segment_1_holddown")]).toEqual([36000, 6000, 3157.9]);
    expect([value(r, "segment_2_overturning"), value(r, "segment_2_resisting"), value(r, "segment_2_holddown")]).toEqual([18000, 1500, 3666.7]);
    expect(unit(r, "segment_1_holddown")).toBe("lbf");
    expect(value(r, "segment_2_aspect_ratio")).toBe(1.8);
  });

  it("without a dead load no resistance is counted (null, conservative), and a heavy dead load gives no uplift", () => {
    const { dead_load_plf: _d, dead_load_factor: _k, ...noDead } = BASE;
    const r = run("struct.shear_wall_unit_shear", noDead);
    expect(value(r, "segment_1_resisting")).toBeNull();
    expect(value(r, "segment_1_holddown")).toBeCloseTo(36000 / 9.5, 1);
    const heavy = run("struct.shear_wall_unit_shear", { ...BASE, dead_load_plf: 5000 });
    expect(value(heavy, "segment_1_holddown")).toBe(0);
    expect(value(r, "utilisation")).toBeNull();
  });

  it("refuses a dead load without its factor, and a segment too short for its hold-downs is an error", () => {
    const { dead_load_factor: _k, ...noFactor } = BASE;
    expect(refused("struct.shear_wall_unit_shear", noFactor)).toContain("dead_load_factor");
    const short = run("struct.shear_wall_unit_shear", { ...BASE, segments: [{ length_ft: 0.4 }] });
    expect(value(short, "segment_1_holddown")).toBeNull();
    expect(short.issues.some((i) => i.severity === "error" && i.message.includes("too short"))).toBe(true);
  });
});
