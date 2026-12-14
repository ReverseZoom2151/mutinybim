/**
 * @jest-environment node
 *
 * The footing geotechnical calcs on the calc point, through the real
 * registry: `struct.geo_bearing_capacity_general`,
 * `struct.geo_consolidation_settlement` and `struct.geo_immediate_settlement`.
 * Each case is worked by hand in its comment with synthetic textbook-style
 * soil values. Missing inputs are refused; a missing factor of safety or
 * allowable leaves its value null ("not checked"), never zero or a pass.
 */
import { PackSet, installedFirstPartyPacks, runPackCalc } from "@permitzip/bim-pack";
import { newmarkCornerFactor } from "../src";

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

describe("struct.geo_bearing_capacity_general", () => {
  const SQUARE = {
    n_gamma: "vesic_1973",
    shape: "rectangular",
    width_ft: 5,
    length_ft: 5,
    depth_ft: 3,
    friction_angle_deg: s(30),
    cohesion_psf: s(0),
    unit_weight_above_pcf: s(120),
    unit_weight_below_pcf: s(120),
    load_inclination_deg: 0,
    factor_of_safety: s(3),
  };

  it("a square footing on sand: hand check", () => {
    // φ = 30°: Nq = e^(π·tan30°)·tan²60° = 6.1337 × 3 = 18.401; Nc = 17.401 × cot30° = 30.140; Nγ (Vesic) = 2 × 19.401 × 0.57735 = 22.402.
    // B/L = 1: sq = 1 + tan30° = 1.5774, sγ = 0.6. Df/B = 0.6: dq = 1 + 2 × 0.57735 × 0.5² × 0.6 = 1.1732, dγ = 1. β = 0: i = 1.
    // q = 120 × 3 = 360 psf. qu = 0 + 360 × 18.401 × 1.5774 × 1.1732 + 0.5 × 120 × 5 × 22.402 × 0.6 = 12,258.8 + 4,032.4 = 16,291 psf.
    // Net = 16,291 − 360 = 15,931 psf. FS 3: gross 5,430 psf, net 5,310 psf.
    const r = run("struct.geo_bearing_capacity_general", SQUARE);
    expect([value(r, "nq"), value(r, "nc"), value(r, "ngamma")]).toEqual([18.401, 30.14, 22.402]);
    expect(value(r, "overburden")).toBe(360);
    expect(value(r, "ultimate")).toBe(16291);
    expect(value(r, "net_ultimate")).toBe(15931);
    expect(value(r, "allowable_gross")).toBe(5430);
    expect(value(r, "allowable_net")).toBe(5310);
    expect(r.values.find((v) => v.key === "ultimate")?.unit).toBe("psf");
    expect(r.citations.map((c) => c.text)).toEqual(expect.arrayContaining(["Nγ = 2(Nq + 1)·tanφ (Vesic 1973)", "Shape factors (De Beer 1970)", "Depth factors (Hansen 1970)"]));
  });

  it("Meyerhof and Hansen Nγ: hand check", () => {
    // Meyerhof: (Nq − 1)·tan(1.4 × 30°) = 17.401 × tan42° = 15.668. Hansen: 1.5 × 17.401 × tan30° = 15.070.
    expect(value(run("struct.geo_bearing_capacity_general", { ...SQUARE, n_gamma: "meyerhof_1963" }), "ngamma")).toBe(15.668);
    expect(value(run("struct.geo_bearing_capacity_general", { ...SQUARE, n_gamma: "hansen_1970" }), "ngamma")).toBe(15.07);
  });

  it("an undrained clay strip (φ = 0): hand check", () => {
    // φ = 0: Nc = π + 2 = 5.142, Nq = 1, Nγ = 0. Strip: s = 1. Df/B = 2/4 = 0.5: dc = 1 + 0.4 × 0.5 = 1.2, dq = 1.
    // qu = 1,000 × 5.1416 × 1.2 + 110 × 2 × 1 = 6,169.9 + 220 = 6,390 psf.
    const r = run("struct.geo_bearing_capacity_general", { ...SQUARE, shape: "strip", length_ft: undefined, width_ft: 4, depth_ft: 2, friction_angle_deg: s(0), cohesion_psf: s(1000), unit_weight_above_pcf: s(110), unit_weight_below_pcf: s(110) });
    expect(value(r, "nc")).toBe(5.142);
    expect(value(r, "ultimate")).toBe(6390);
  });

  it("distinguishes a zero allowance from a missing factor and a missing applied pressure", () => {
    const calc = "struct.geo_bearing_capacity_general";
    const zero = run(calc, { ...SQUARE, depth_ft: 0, friction_angle_deg: s(0), applied_pressure_psf: 1 });
    expect(value(zero, "allowable_gross")).toBe(0);
    expect(value(zero, "utilisation")).toBeNull();
    expect(zero.issues).toContainEqual(expect.objectContaining({ severity: "error", message: expect.stringMatching(/zero gross allowance/) }));
    expect(run(calc, SQUARE).issues.some((issue) => issue.message.startsWith("Not checked: no applied pressure"))).toBe(true);
  });

  it("without a factor of safety the allowables are null and not checked; an applied pressure over the allowable is an error", () => {
    const { factor_of_safety: _fs, ...noFs } = SQUARE;
    const r = run("struct.geo_bearing_capacity_general", { ...noFs, applied_pressure_psf: 3000 });
    expect([value(r, "allowable_gross"), value(r, "allowable_net"), value(r, "utilisation")]).toEqual([null, null, null]);
    expect(r.issues.filter((i) => i.severity === "warning" && i.message.startsWith("Not checked")).length).toBe(2);
    const over = run("struct.geo_bearing_capacity_general", { ...SQUARE, applied_pressure_psf: 6000 });
    expect(value(over, "utilisation")).toBe(1.105);
    expect(over.issues.some((i) => i.severity === "error")).toBe(true);
  });

  it("refuses a rectangle without its length, a soil value without a source, and a missing load inclination", () => {
    const { length_ft: _l, ...noLength } = SQUARE;
    expect(refused("struct.geo_bearing_capacity_general", noLength)).toContain("length_ft");
    expect(refused("struct.geo_bearing_capacity_general", { ...SQUARE, friction_angle_deg: 30 })).toContain("friction_angle_deg");
    const { load_inclination_deg: _b, ...noBeta } = SQUARE;
    expect(refused("struct.geo_bearing_capacity_general", noBeta)).toContain("load_inclination_deg");
  });
});

describe("struct.geo_consolidation_settlement", () => {
  const CLAY = { kind: "clay", cc: 0.3, cr: 0.05, e0: 0.9, ocr: 1, source: SRC };
  const BASE = {
    footing: { shape: "rectangular", width_ft: 6, length_ft: 6 },
    net_pressure_psf: 2000,
    distribution: "two_to_one",
    base_effective_stress_psf: 480,
    layers: [
      { label: "Sand", thickness_ft: 4, effective_unit_weight_pcf: 120, soil: { kind: "granular" } },
      { label: "Clay", thickness_ft: 10, effective_unit_weight_pcf: 60, soil: CLAY },
    ],
  };

  it("a normally consolidated clay under a square footing, 2:1: hand check", () => {
    // Clay mid-depth z = 4 + 5 = 9 ft below the base. σ'0 = 480 + 4 × 120 + 5 × 60 = 1,260 psf.
    // 2:1: Δσ = 2,000 × 6 × 6/(15 × 15) = 320 psf.
    // S = 0.3 × 10/1.9 × log(1,580/1,260) = 1.5789 × 0.098287 = 0.15519 ft = 1.862 in.
    const r = run("struct.geo_consolidation_settlement", BASE);
    expect([value(r, "layer_2_mid_depth"), value(r, "layer_2_initial_stress"), value(r, "layer_2_stress_increase")]).toEqual([9, 1260, 320]);
    expect(value(r, "layer_2_settlement")).toBe(1.862);
    expect(value(r, "total_settlement")).toBe(1.862);
    // The sand is declared granular: its settlement is null (not part of this calc), not zero.
    expect(value(r, "layer_1_settlement")).toBeNull();
    expect(r.values.find((v) => v.key === "total_settlement")?.unit).toBe("in");
  });

  it("Boussinesq under the centre: hand check", () => {
    // m = n = 3/9 = 0.3333: Newmark's corner factor = 0.04473 (worked: 0.36181 + arctan 0.20306 = 0.56215, ÷ 4π).
    // Δσ = 4 × 2,000 × 0.044734 = 357.9 psf; S = 1.5789 × log(1,617.9/1,260) = 2.057 in.
    expect(newmarkCornerFactor(1 / 3, 1 / 3)).toBeCloseTo(0.044734, 5);
    const r = run("struct.geo_consolidation_settlement", { ...BASE, distribution: "boussinesq_center" });
    expect(value(r, "layer_2_stress_increase")).toBe(357.9);
    expect(value(r, "layer_2_settlement")).toBe(2.057);
  });

  it("a strip by Boussinesq: hand check", () => {
    // B = 6 ft, z = 9 ft: α = 2·arctan(3/9) = 0.6435 rad; Δσ = 2,000/π × (0.6435 + sin 0.6435) = 2,000/π × 1.2435 = 791.6 psf.
    const r = run("struct.geo_consolidation_settlement", { ...BASE, footing: { shape: "strip", width_ft: 6 }, distribution: "boussinesq_center" });
    expect(value(r, "layer_2_stress_increase")).toBe(791.6);
  });

  it("overconsolidated clay: Cr below σ'p, Cr then Cc past it: hand check", () => {
    // OCR 1.5: σ'p = 1,890 > σ'f = 1,580, so S = 0.05 × 10/1.9 × 0.098287 = 0.025865 ft = 0.310 in.
    // OCR 1.1: σ'p = 1,386 < 1,580: S = 0.26316 × log(1,386/1,260) + 1.5789 × log(1,580/1,386) = 0.010893 + 0.089833 ft = 1.209 in.
    expect(value(run("struct.geo_consolidation_settlement", { ...BASE, layers: [BASE.layers[0], { ...BASE.layers[1], soil: { ...CLAY, ocr: 1.5 } }] }), "total_settlement")).toBe(0.31);
    expect(value(run("struct.geo_consolidation_settlement", { ...BASE, layers: [BASE.layers[0], { ...BASE.layers[1], soil: { ...CLAY, ocr: 1.1 } }] }), "total_settlement")).toBe(1.209);
  });

  it("all-granular gives a null total and a not-checked warning, never zero", () => {
    const r = run("struct.geo_consolidation_settlement", { ...BASE, layers: [BASE.layers[0]] });
    expect(value(r, "total_settlement")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked"))).toBe(true);
  });

  it("refuses a layer without its soil, clay values without a source, and OCR below 1", () => {
    expect(refused("struct.geo_consolidation_settlement", { ...BASE, layers: [{ thickness_ft: 10, effective_unit_weight_pcf: 60 }] })).toContain("layers.0.soil");
    const { source: _s, ...noSource } = CLAY;
    expect(refused("struct.geo_consolidation_settlement", { ...BASE, layers: [{ ...BASE.layers[1], soil: noSource }] })).toContain("source");
    expect(refused("struct.geo_consolidation_settlement", { ...BASE, layers: [{ ...BASE.layers[1], soil: { ...CLAY, ocr: 0.8 } }] })).toContain("underconsolidated");
  });
});

describe("struct.geo_immediate_settlement", () => {
  const BASE = { net_pressure_psf: 3000, width_ft: 6, elastic_modulus_ksf: s(300), poisson_ratio: s(0.3), influence_factor: s(1.12), allowable_settlement_in: s(1) };

  it("elastic settlement: hand check", () => {
    // Se = 3,000 × 6 × (1 − 0.3²) × 1.12/300,000 psf = 18,345.6/300,000 = 0.061152 ft = 0.734 in; 0.734/1 = 0.734.
    const r = run("struct.geo_immediate_settlement", BASE);
    expect(r.values.map((v) => [v.key, v.value, v.unit])).toEqual([
      ["settlement", 0.734, "in"],
      ["utilisation", 0.734, "ratio"],
    ]);
  });

  it("without an allowable the settlement is not compared; the influence factor needs its source", () => {
    const { allowable_settlement_in: _a, ...noAllow } = BASE;
    const r = run("struct.geo_immediate_settlement", noAllow);
    expect(value(r, "utilisation")).toBeNull();
    expect(r.issues.some((i) => i.severity === "warning" && i.message.startsWith("Not checked"))).toBe(true);
    expect(refused("struct.geo_immediate_settlement", { ...BASE, influence_factor: 1.12 })).toContain("influence_factor");
    const { elastic_modulus_ksf: _e, ...noEs } = BASE;
    expect(refused("struct.geo_immediate_settlement", noEs)).toContain("elastic_modulus_ksf");
  });
});
