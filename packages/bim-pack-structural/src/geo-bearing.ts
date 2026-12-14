import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { givenCite, licensedReviewIssue, notChecked, reportedRatio, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";

/**
 * `struct.geo_bearing_capacity_general`: the ultimate bearing capacity of a shallow
 * footing by the general bearing capacity equation (Terzaghi's form extended
 * by Meyerhof with shape, depth and inclination factors):
 *
 *   qu = c·Nc·sc·dc·ic + q·Nq·sq·dq·iq + ½·γ·B·Nγ·sγ·dγ·iγ,   q = γ_above·Df
 *
 *   Nq = e^(π·tanφ)·tan²(45° + φ/2)              (Prandtl, Reissner)
 *   Nc = (Nq − 1)·cotφ, or π + 2 for φ = 0
 *   Nγ = 2(Nq + 1)tanφ (Vesic 1973), (Nq − 1)tan(1.4φ) (Meyerhof 1963)
 *        or 1.5(Nq − 1)tanφ (Hansen 1970), chosen by `n_gamma`
 *   shape (De Beer 1970):  sc = 1 + (B/L)(Nq/Nc), sq = 1 + (B/L)tanφ, sγ = 1 − 0.4(B/L)
 *   depth (Hansen 1970):   k = Df/B (Df/B ≤ 1) or arctan(Df/B) in radians;
 *                          dq = 1 + 2tanφ(1 − sinφ)²k, dc = dq − (1 − dq)/(Nc·tanφ),
 *                          dc = 1 + 0.4k for φ = 0, dγ = 1
 *   inclination (Meyerhof 1963, Hanna and Meyerhof 1981):
 *                          ic = iq = (1 − β/90°)², iγ = (1 − β/φ)² (0 when β ≥ φ)
 *
 * Net ultimate = qu − q. The allowable bearing pressures (gross qu/FS and net
 * (qu − q)/FS) are worked out only when a factor of safety is given with its
 * source. Soil strength and unit weights come from the geotechnical report.
 */

export const BEARING_CAPACITY_CALC_ID = "struct.geo_bearing_capacity_general";

const method = (clause: string, detail: string, text: string): CalcCitation => ({ source: "method", code: "General bearing capacity equation", edition: null, clause, detail, text });

export const BEARING_GENERAL = method("Terzaghi (1943), Meyerhof (1963)", "qu = c·Nc·sc·dc·ic + q·Nq·sq·dq·iq + ½·γ·B·Nγ·sγ·dγ·iγ", "General bearing capacity equation (Terzaghi 1943, Meyerhof 1963)");
export const BEARING_NQ_NC = method("Prandtl (1921), Reissner (1924)", "Nq = e^(π·tanφ)·tan²(45° + φ/2); Nc = (Nq − 1)·cotφ, π + 2 for φ = 0", "Bearing capacity factors Nq and Nc (Prandtl 1921, Reissner 1924)");
const N_GAMMA: Readonly<Record<"vesic_1973" | "meyerhof_1963" | "hansen_1970", CalcCitation>> = {
  vesic_1973: method("Vesic (1973)", "Nγ = 2(Nq + 1)·tanφ", "Nγ = 2(Nq + 1)·tanφ (Vesic 1973)"),
  meyerhof_1963: method("Meyerhof (1963)", "Nγ = (Nq − 1)·tan(1.4φ)", "Nγ = (Nq − 1)·tan(1.4φ) (Meyerhof 1963)"),
  hansen_1970: method("Hansen (1970)", "Nγ = 1.5(Nq − 1)·tanφ", "Nγ = 1.5(Nq − 1)·tanφ (Hansen 1970)"),
};
export const BEARING_SHAPE = method("De Beer (1970)", "sc = 1 + (B/L)(Nq/Nc); sq = 1 + (B/L)·tanφ; sγ = 1 − 0.4(B/L)", "Shape factors (De Beer 1970)");
export const BEARING_DEPTH = method("Hansen (1970)", "dq = 1 + 2tanφ(1 − sinφ)²·k; dc = dq − (1 − dq)/(Nc·tanφ); dγ = 1; k = Df/B or arctan(Df/B)", "Depth factors (Hansen 1970)");
export const BEARING_INCLINATION = method("Meyerhof (1963), Hanna and Meyerhof (1981)", "ic = iq = (1 − β/90°)²; iγ = (1 − β/φ)²", "Inclination factors (Meyerhof 1963; Hanna and Meyerhof 1981)");

export const bearingCapacityInputSchema = z
  .object({
    /** Which Nγ expression to use. */
    n_gamma: z.enum(["vesic_1973", "meyerhof_1963", "hansen_1970"]),
    /** "strip" for a continuous footing (B/L = 0), "rectangular" for a pad (give length_ft; a square pad has length = width). */
    shape: z.enum(["strip", "rectangular"]),
    /** Footing width B, ft (the smaller plan dimension). */
    width_ft: z.number().finite().positive().max(500),
    /** Footing length L, ft. Required for a rectangular footing. */
    length_ft: z.number().finite().positive().max(5000).optional(),
    /** Depth of the footing base below the adjacent grade, Df, ft. */
    depth_ft: z.number().finite().min(0).max(500),
    /** Soil friction angle φ, degrees (drained or undrained, as the report gives for the case checked). */
    friction_angle_deg: sourced(z.number().finite().min(0).max(50)),
    /** Soil cohesion c, psf (0 for a clean sand, su for an undrained clay with φ = 0). */
    cohesion_psf: sourced(z.number().finite().min(0).max(1e6)),
    /** Unit weight of the soil above the footing base, pcf (effective where it is below the water table). */
    unit_weight_above_pcf: sourced(z.number().finite().positive().max(200)),
    /** Unit weight of the soil below the footing base, pcf (effective where it is below the water table). */
    unit_weight_below_pcf: sourced(z.number().finite().positive().max(200)),
    /** Load inclination from vertical β, degrees: give 0 for a vertical load. */
    load_inclination_deg: z.number().finite().min(0).max(89),
    /** Factor of safety on the ultimate bearing capacity. Without it the allowable pressures are not worked out. */
    factor_of_safety: sourced(z.number().finite().min(1).max(10)).optional(),
    /** Gross applied bearing pressure at the footing base, psf (service load). Compared only with a factor of safety. */
    applied_pressure_psf: z.number().finite().positive().max(1e7).optional(),
  })
  .strict()
  .refine((i) => i.shape === "strip" || i.length_ft !== undefined, { message: "A rectangular footing needs its length (length_ft)", path: ["length_ft"] })
  .refine((i) => i.shape === "strip" || (i.length_ft ?? 0) >= i.width_ft, { message: "Give the smaller plan dimension as width_ft and the larger as length_ft", path: ["length_ft"] });
export type BearingCapacityInput = z.input<typeof bearingCapacityInputSchema>;

export interface BearingFactors {
  readonly nc: number;
  readonly nq: number;
  readonly ngamma: number;
}

export interface BearingCapacityResult {
  readonly factors: BearingFactors;
  readonly shape: { readonly sc: number; readonly sq: number; readonly sgamma: number };
  readonly depth: { readonly dc: number; readonly dq: number; readonly dgamma: number };
  readonly inclination: { readonly ic: number; readonly iq: number; readonly igamma: number };
  readonly overburdenPsf: number;
  readonly cohesionTermPsf: number;
  readonly overburdenTermPsf: number;
  readonly weightTermPsf: number;
  readonly ultimatePsf: number;
  readonly netUltimatePsf: number;
  /** qu/FS and (qu − q)/FS; null without a factor of safety. */
  readonly allowableGrossPsf: number | null;
  readonly allowableNetPsf: number | null;
  /** Applied ÷ allowable gross; null without both. */
  readonly utilisation: number | null;
}

const RAD = Math.PI / 180;

/** Nc, Nq and Nγ for a friction angle in degrees. */
export function bearingFactors(phiDeg: number, nGamma: keyof typeof N_GAMMA): BearingFactors {
  if (phiDeg === 0) return { nc: Math.PI + 2, nq: 1, ngamma: 0 };
  const t = Math.tan(phiDeg * RAD);
  const nq = Math.exp(Math.PI * t) * Math.tan((45 + phiDeg / 2) * RAD) ** 2;
  const nc = (nq - 1) / t;
  const ngamma = nGamma === "vesic_1973" ? 2 * (nq + 1) * t : nGamma === "meyerhof_1963" ? (nq - 1) * Math.tan(1.4 * phiDeg * RAD) : 1.5 * (nq - 1) * t;
  return { nc, nq, ngamma };
}

export function bearingCapacity(i: z.output<typeof bearingCapacityInputSchema>): BearingCapacityResult {
  const phi = i.friction_angle_deg.value;
  const c = i.cohesion_psf.value;
  const B = i.width_ft;
  const bOverL = i.shape === "strip" ? 0 : B / (i.length_ft ?? B);
  const f = bearingFactors(phi, i.n_gamma);
  const t = Math.tan(phi * RAD);
  const shape = { sc: 1 + bOverL * (f.nq / f.nc), sq: 1 + bOverL * t, sgamma: 1 - 0.4 * bOverL };
  const ratio = i.depth_ft / B;
  const k = ratio <= 1 ? ratio : Math.atan(ratio);
  let depth: BearingCapacityResult["depth"];
  if (phi === 0) depth = { dc: 1 + 0.4 * k, dq: 1, dgamma: 1 };
  else {
    const dq = 1 + 2 * t * (1 - Math.sin(phi * RAD)) ** 2 * k;
    depth = { dc: dq - (1 - dq) / (f.nc * t), dq, dgamma: 1 };
  }
  const beta = i.load_inclination_deg;
  const icq = (1 - beta / 90) ** 2;
  const igamma = phi === 0 ? 1 : beta >= phi ? 0 : (1 - beta / phi) ** 2;
  const inclination = { ic: icq, iq: icq, igamma };
  const q = i.unit_weight_above_pcf.value * i.depth_ft;
  const cohesionTerm = c * f.nc * shape.sc * depth.dc * inclination.ic;
  const overburdenTerm = q * f.nq * shape.sq * depth.dq * inclination.iq;
  const weightTerm = 0.5 * i.unit_weight_below_pcf.value * B * f.ngamma * shape.sgamma * depth.dgamma * inclination.igamma;
  const qu = cohesionTerm + overburdenTerm + weightTerm;
  const fs = i.factor_of_safety?.value;
  const allowableGross = fs === undefined ? null : qu / fs;
  return {
    factors: f,
    shape,
    depth,
    inclination,
    overburdenPsf: q,
    cohesionTermPsf: cohesionTerm,
    overburdenTermPsf: overburdenTerm,
    weightTermPsf: weightTerm,
    ultimatePsf: qu,
    netUltimatePsf: qu - q,
    allowableGrossPsf: allowableGross,
    allowableNetPsf: fs === undefined ? null : (qu - q) / fs,
    utilisation: allowableGross !== null && i.applied_pressure_psf !== undefined && allowableGross > 0 ? i.applied_pressure_psf / allowableGross : null,
  };
}

export function runBearingCapacity(i: z.output<typeof bearingCapacityInputSchema>): CalcOutput<BearingCapacityResult> {
  const r = bearingCapacity(i);
  const soil = [
    givenCite("φ", i.friction_angle_deg, "design_criteria"),
    givenCite("c", i.cohesion_psf, "design_criteria"),
    givenCite("γ above the base", i.unit_weight_above_pcf, "design_criteria"),
    givenCite("γ below the base", i.unit_weight_below_pcf, "design_criteria"),
  ];
  const ng = N_GAMMA[i.n_gamma];
  const all = [BEARING_GENERAL, BEARING_NQ_NC, ng, BEARING_SHAPE, BEARING_DEPTH, BEARING_INCLINATION];
  const fsCite = i.factor_of_safety ? [BEARING_GENERAL, givenCite("FS", i.factor_of_safety, "design_criteria")] : [BEARING_GENERAL];
  const values: CalcValueRow[] = [
    { key: "nc", label: "Nc", value: roundTo(r.factors.nc, 3), unit: "ratio", cite: [BEARING_NQ_NC, soil[0] as CalcCitation] },
    { key: "nq", label: "Nq", value: roundTo(r.factors.nq, 3), unit: "ratio", cite: [BEARING_NQ_NC, soil[0] as CalcCitation] },
    { key: "ngamma", label: "Nγ", value: roundTo(r.factors.ngamma, 3), unit: "ratio", cite: [ng, soil[0] as CalcCitation] },
    { key: "overburden", label: "Overburden at the base q = γ·Df", value: roundTo(r.overburdenPsf, 1), unit: "psf", cite: [BEARING_GENERAL, soil[2] as CalcCitation] },
    { key: "ultimate", label: "Ultimate bearing capacity qu", value: roundTo(r.ultimatePsf, 0), unit: "psf", cite: [...all, ...soil] },
    { key: "net_ultimate", label: "Net ultimate bearing capacity qu − q", value: roundTo(r.netUltimatePsf, 0), unit: "psf", cite: [...all, ...soil] },
    { key: "allowable_gross", label: "Allowable bearing pressure, gross qu/FS", value: r.allowableGrossPsf === null ? null : roundTo(r.allowableGrossPsf, 0), unit: "psf", cite: fsCite },
    { key: "allowable_net", label: "Allowable bearing pressure, net (qu − q)/FS", value: r.allowableNetPsf === null ? null : roundTo(r.allowableNetPsf, 0), unit: "psf", cite: fsCite },
    { key: "utilisation", label: "Applied ÷ allowable gross", value: reportedRatio(r.utilisation), unit: "ratio", cite: fsCite },
  ];
  const f3 = (v: number) => roundTo(v, 3);
  const steps: CalcStepRow[] = [
    { label: "Bearing factors", detail: `φ = ${i.friction_angle_deg.value}°: Nc = ${f3(r.factors.nc)}, Nq = ${f3(r.factors.nq)}, Nγ = ${f3(r.factors.ngamma)} (${ng.clause})`, cite: [BEARING_NQ_NC, ng] },
    { label: "Shape", detail: `B/L = ${i.shape === "strip" ? "0 (strip)" : f3(i.width_ft / (i.length_ft ?? i.width_ft))}: sc = ${f3(r.shape.sc)}, sq = ${f3(r.shape.sq)}, sγ = ${f3(r.shape.sgamma)}`, cite: [BEARING_SHAPE] },
    { label: "Depth", detail: `Df/B = ${f3(i.depth_ft / i.width_ft)}: dc = ${f3(r.depth.dc)}, dq = ${f3(r.depth.dq)}, dγ = 1`, cite: [BEARING_DEPTH] },
    { label: "Inclination", detail: `β = ${i.load_inclination_deg}°: ic = iq = ${f3(r.inclination.ic)}, iγ = ${f3(r.inclination.igamma)}`, cite: [BEARING_INCLINATION] },
    {
      label: "Ultimate",
      detail: `qu = ${roundTo(r.cohesionTermPsf, 1)} (cohesion) + ${roundTo(r.overburdenTermPsf, 1)} (overburden, q = ${roundTo(r.overburdenPsf, 1)} psf) + ${roundTo(r.weightTermPsf, 1)} (soil weight) = ${roundTo(r.ultimatePsf, 0)} psf; net = ${roundTo(r.netUltimatePsf, 0)} psf`,
      cite: [BEARING_GENERAL],
    },
  ];
  if (r.allowableGrossPsf !== null && r.allowableNetPsf !== null) steps.push({ label: "Allowable", detail: `FS = ${i.factor_of_safety?.value}: gross ${roundTo(r.allowableGrossPsf, 0)} psf, net ${roundTo(r.allowableNetPsf, 0)} psf`, cite: fsCite });
  const issues: CalcIssueRow[] = [];
  if (r.allowableGrossPsf === null) issues.push(notChecked("no factor of safety was given, so the allowable bearing pressures are null. Give factor_of_safety with its source (the geotechnical report or the project criteria)."));
  if (r.allowableGrossPsf === null && i.applied_pressure_psf !== undefined) issues.push(notChecked("the applied pressure cannot be compared until a factor of safety is supplied."));
  if (r.allowableGrossPsf === 0 && i.applied_pressure_psf !== undefined) {
    issues.push({ severity: "error", message: "Positive applied pressure exceeds the zero gross allowance. Utilisation is undefined.", cite: fsCite });
  }
  if (i.applied_pressure_psf === undefined && r.allowableGrossPsf !== null) issues.push(notChecked("no applied pressure was given. Give applied_pressure_psf to compare against the gross allowance."));
  if (r.utilisation !== null && r.utilisation > 1) issues.push({ severity: "error", message: "Applied pressure exceeds the gross bearing allowance.", cite: fsCite });
  if (i.friction_angle_deg.value > 0 && i.load_inclination_deg >= i.friction_angle_deg.value)
    issues.push({ severity: "warning", message: `The load inclination (${i.load_inclination_deg}°) is not less than φ (${i.friction_angle_deg.value}°): the soil-weight term is taken as zero and sliding governs; check sliding.`, cite: [BEARING_INCLINATION] });
  issues.push({
    severity: "info",
    message: "Concentric load on level ground. Eccentricity (effective width), a sloping ground or base, a water table within B below the base (give effective unit weights), layered soil, punching in loose soil and settlement are not part of this calc.",
    cite: [],
  });
  issues.push(licensedReviewIssue("the soil strength, unit weights and factor of safety come from the geotechnical report."));
  return { values, steps, issues, detail: r };
}

const REPORT = "Synthetic soil values for the example (use the project's geotechnical report)";

export const BEARING_CAPACITY_EXAMPLE: BearingCapacityInput = {
  n_gamma: "vesic_1973",
  shape: "rectangular",
  width_ft: 5,
  length_ft: 5,
  depth_ft: 3,
  friction_angle_deg: { value: 30, source: REPORT },
  cohesion_psf: { value: 0, source: REPORT },
  unit_weight_above_pcf: { value: 120, source: REPORT },
  unit_weight_below_pcf: { value: 120, source: REPORT },
  load_inclination_deg: 0,
  factor_of_safety: { value: 3, source: "Synthetic example factor of safety (use the geotechnical report)" },
  applied_pressure_psf: 3000,
};

export const BEARING_CAPACITY_CALC = defineCalc({
  id: BEARING_CAPACITY_CALC_ID,
  version: "1.0.0",
  domain: "struct",
  title: "Shallow footing bearing capacity (general equation)",
  summary: "Ultimate and net bearing capacity of a strip or rectangular footing from c, φ and unit weights, with shape, depth and inclination factors and Nγ by Vesic, Meyerhof or Hansen; allowable gross and net pressures only when a factor of safety is given with its source.",
  codeFamily: null,
  needsModel: false,
  input: bearingCapacityInputSchema,
  example: BEARING_CAPACITY_EXAMPLE,
  run: (input) => runBearingCapacity(input),
});
