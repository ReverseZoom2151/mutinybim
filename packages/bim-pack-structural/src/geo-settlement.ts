import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { givenCite, licensedReviewIssue, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";

/**
 * Footing settlement, two calcs:
 *
 * `struct.geo_consolidation_settlement`: primary consolidation of clay layers
 * below a footing by one-dimensional consolidation theory (Terzaghi), per
 * layer at its mid-depth:
 *
 *   σ'p = OCR·σ'0
 *   σ'0 + Δσ ≤ σ'p:  S = Cr·H/(1 + e0)·log(σ'f/σ'0)
 *   σ'0 = σ'p (OCR 1): S = Cc·H/(1 + e0)·log(σ'f/σ'0)
 *   otherwise:       S = Cr·H/(1 + e0)·log(σ'p/σ'0) + Cc·H/(1 + e0)·log(σ'f/σ'p)
 *
 * with the stress increase Δσ under the footing's centre by the 2:1 method
 * (Δσ = q·B·L/((B + z)(L + z)), q·B/(B + z) for a strip) or by Boussinesq
 * (rectangle: four corner rectangles by Newmark's integration; strip:
 * Δσ = q/π·(α + sinα), α = 2·arctan(B/2z)).
 *
 * `struct.geo_immediate_settlement`: elastic settlement Se = q·B·(1 − ν²)·I/Es,
 * the influence factor I given with its source for the footing's shape,
 * rigidity, the point and the width it is stated for.
 */

export const CONSOLIDATION_CALC_ID = "struct.geo_consolidation_settlement";
export const IMMEDIATE_SETTLEMENT_CALC_ID = "struct.geo_immediate_settlement";

const method = (code: string, clause: string, detail: string, text: string): CalcCitation => ({ source: "method", code, edition: null, clause, detail, text });

export const CONSOLIDATION_METHOD = method("One-dimensional consolidation", "Terzaghi (1925)", "S = Cc·H/(1+e0)·log(σ'f/σ'p) + Cr·H/(1+e0)·log(σ'p/σ'0), by OCR", "Primary consolidation settlement, one-dimensional (Terzaghi), Cc/Cr by OCR");
export const STRESS_TWO_TO_ONE = method("Stress distribution", "2:1 (Boston Code) method", "Δσ = q·B·L/((B + z)(L + z)); strip q·B/(B + z)", "Stress increase by the 2:1 method");
export const STRESS_BOUSSINESQ = method("Stress distribution", "Boussinesq (1885); Newmark (1935) rectangle integration", "centre of a uniformly loaded rectangle: 4 × corner factor; strip: Δσ = q/π·(α + sinα)", "Stress increase under the centre by Boussinesq elastic theory (Newmark integration)");
export const ELASTIC_METHOD = method("Elastic settlement", "Timoshenko and Goodier (1951) form", "Se = q·B·(1 − ν²)·I/Es", "Immediate (elastic) settlement Se = q·B·(1 − ν²)·I/Es");

const footingSchema = z
  .object({
    shape: z.enum(["strip", "rectangular"]),
    /** Footing width B, ft. */
    width_ft: z.number().finite().positive().max(500),
    /** Footing length L, ft; required for a rectangular footing. */
    length_ft: z.number().finite().positive().max(5000).optional(),
  })
  .strict()
  .refine((f) => f.shape === "strip" || f.length_ft !== undefined, { message: "A rectangular footing needs its length (length_ft)", path: ["length_ft"] });

const claySchema = z
  .object({
    kind: z.literal("clay"),
    /** Compression index. */
    cc: z.number().finite().positive().max(10),
    /** Recompression (swell) index. */
    cr: z.number().finite().positive().max(10),
    /** Initial void ratio. */
    e0: z.number().finite().positive().max(20),
    /** Overconsolidation ratio σ'p/σ'0 at mid-layer (1 for normally consolidated). */
    ocr: z.number().finite().min(1, "OCR below 1 (an underconsolidated clay) is outside this calc").max(100),
    /** Where Cc, Cr, e0 and OCR came from: "lab consolidation test B-2 S-4", "geotechnical report GR-1, Table 3". */
    source: z.string().trim().min(3, "Say where the consolidation values came from").max(200),
  })
  .strict();

/** A layer you declare does not consolidate (sand, gravel, rock). Its settlement is not part of this calc: see struct.geo_immediate_settlement. */
const granularSchema = z.object({ kind: z.literal("granular") }).strict();

export const consolidationInputSchema = z
  .object({
    footing: footingSchema,
    /** Net pressure the footing adds at its base, psf. */
    net_pressure_psf: z.number().finite().positive().max(1e6),
    /** How the stress increase spreads with depth. */
    distribution: z.enum(["two_to_one", "boussinesq_center"]),
    /** Vertical effective stress at the footing base before loading, psf (from the overburden and the water table). */
    base_effective_stress_psf: z.number().finite().min(0).max(1e6),
    /** Layers from the footing base down, in order. */
    layers: z
      .array(
        z
          .object({
            label: z.string().trim().max(40).optional(),
            thickness_ft: z.number().finite().positive().max(1000),
            /** Effective (buoyant below the water table) unit weight, pcf. */
            effective_unit_weight_pcf: z.number().finite().positive().max(200),
            soil: z.discriminatedUnion("kind", [claySchema, granularSchema]),
          })
          .strict(),
      )
      .min(1)
      .max(30),
  })
  .strict();
export type ConsolidationInput = z.input<typeof consolidationInputSchema>;

/** Newmark's influence factor for the corner of a uniformly loaded m·z by n·z rectangle at depth z. */
export function newmarkCornerFactor(m: number, n: number): number {
  const m2 = m * m;
  const n2 = n * n;
  const s = m2 + n2 + 1;
  const root = Math.sqrt(s);
  const a = (2 * m * n * root) / (s + m2 * n2);
  const b = (m2 + n2 + 2) / s;
  const den = s - m2 * n2;
  let angle = Math.atan((2 * m * n * root) / den);
  if (den < 0) angle += Math.PI;
  return (a * b + angle) / (4 * Math.PI);
}

/** Stress increase under the footing's centre at depth z below its base, psf. */
export function stressIncreasePsf(footing: { readonly shape: "strip" | "rectangular"; readonly width_ft: number; readonly length_ft?: number | undefined }, q: number, z: number, distribution: "two_to_one" | "boussinesq_center"): number {
  const B = footing.width_ft;
  const L = footing.length_ft ?? B;
  if (z <= 0) return q;
  if (distribution === "two_to_one") return footing.shape === "strip" ? (q * B) / (B + z) : (q * B * L) / ((B + z) * (L + z));
  if (footing.shape === "strip") {
    const alpha = 2 * Math.atan(B / (2 * z));
    return (q / Math.PI) * (alpha + Math.sin(alpha));
  }
  return 4 * q * newmarkCornerFactor(B / 2 / z, L / 2 / z);
}

export interface ConsolidationLayerResult {
  readonly label: string;
  readonly kind: "clay" | "granular";
  readonly midDepthFt: number;
  readonly initialStressPsf: number;
  readonly stressIncreasePsf: number;
  readonly preconsolidationPsf: number | null;
  /** ft; null for a granular layer (not part of this calc). */
  readonly settlementFt: number | null;
  readonly branch: "recompression" | "virgin" | "both" | null;
}

export interface ConsolidationResult {
  readonly layers: readonly ConsolidationLayerResult[];
  /** Sum over the clay layers, ft; null when there is no clay layer. */
  readonly totalFt: number | null;
}

export function consolidationSettlement(i: z.output<typeof consolidationInputSchema>): ConsolidationResult {
  let top = 0;
  let stressAtTop = i.base_effective_stress_psf;
  const layers = i.layers.map((layer, n): ConsolidationLayerResult => {
    const H = layer.thickness_ft;
    const mid = top + H / 2;
    const s0 = stressAtTop + (layer.effective_unit_weight_pcf * H) / 2;
    const ds = stressIncreasePsf(i.footing, i.net_pressure_psf, mid, i.distribution);
    top += H;
    stressAtTop += layer.effective_unit_weight_pcf * H;
    const label = layer.label ?? `Layer ${n + 1}`;
    if (layer.soil.kind === "granular") return { label, kind: "granular", midDepthFt: mid, initialStressPsf: s0, stressIncreasePsf: ds, preconsolidationPsf: null, settlementFt: null, branch: null };
    const { cc, cr, e0, ocr } = layer.soil;
    const sp = ocr * s0;
    const sf = s0 + ds;
    const k = H / (1 + e0);
    let settlement: number;
    let branch: ConsolidationLayerResult["branch"];
    if (sf <= sp) {
      settlement = cr * k * Math.log10(sf / s0);
      branch = "recompression";
    } else if (sp <= s0) {
      settlement = cc * k * Math.log10(sf / s0);
      branch = "virgin";
    } else {
      settlement = cr * k * Math.log10(sp / s0) + cc * k * Math.log10(sf / sp);
      branch = "both";
    }
    return { label, kind: "clay", midDepthFt: mid, initialStressPsf: s0, stressIncreasePsf: ds, preconsolidationPsf: sp, settlementFt: settlement, branch };
  });
  const clay = layers.filter((l) => l.settlementFt !== null);
  return { layers, totalFt: clay.length === 0 ? null : clay.reduce((s, l) => s + (l.settlementFt ?? 0), 0) };
}

const ftToIn = (v: number): number => to(qty("length", v, "ft"), "in");

export function runConsolidation(i: z.output<typeof consolidationInputSchema>): CalcOutput<ConsolidationResult> {
  const r = consolidationSettlement(i);
  const stressCite = i.distribution === "two_to_one" ? STRESS_TWO_TO_ONE : STRESS_BOUSSINESQ;
  const values: CalcValueRow[] = [];
  const steps: CalcStepRow[] = [];
  const issues: CalcIssueRow[] = [];
  const allCites: CalcCitation[] = [CONSOLIDATION_METHOD, stressCite];
  r.layers.forEach((l, n) => {
    const k = `layer_${n + 1}`;
    const input = i.layers[n];
    const soilCite: CalcCitation[] = input && input.soil.kind === "clay" ? [{ source: "design_criteria", code: "Given with the inputs", edition: null, clause: input.soil.source, detail: `Cc = ${input.soil.cc}, Cr = ${input.soil.cr}, e0 = ${input.soil.e0}, OCR = ${input.soil.ocr}`, text: `${l.label}: Cc = ${input.soil.cc}, Cr = ${input.soil.cr}, e0 = ${input.soil.e0}, OCR = ${input.soil.ocr}, as given (source: ${input.soil.source})` }] : [];
    allCites.push(...soilCite);
    values.push(
      { key: `${k}_mid_depth`, label: `${l.label}: mid-depth below the footing base`, value: roundTo(l.midDepthFt, 3), unit: "ft", cite: [CONSOLIDATION_METHOD] },
      { key: `${k}_initial_stress`, label: `${l.label}: σ'0 at mid-depth`, value: roundTo(l.initialStressPsf, 1), unit: "psf", cite: [CONSOLIDATION_METHOD] },
      { key: `${k}_stress_increase`, label: `${l.label}: Δσ at mid-depth`, value: roundTo(l.stressIncreasePsf, 1), unit: "psf", cite: [stressCite] },
      {
        key: `${k}_settlement`,
        label: l.kind === "granular" ? `${l.label}: granular, not part of this calc` : `${l.label}: primary consolidation`,
        value: l.settlementFt === null ? null : roundTo(ftToIn(l.settlementFt), 3),
        unit: "in",
        cite: [CONSOLIDATION_METHOD, stressCite, ...soilCite],
      },
    );
    steps.push({
      label: l.label,
      detail:
        l.kind === "granular"
          ? `Granular (as given): no primary consolidation; σ'0 = ${roundTo(l.initialStressPsf, 1)} psf at ${roundTo(l.midDepthFt, 3)} ft`
          : `z = ${roundTo(l.midDepthFt, 3)} ft: σ'0 = ${roundTo(l.initialStressPsf, 1)} psf, Δσ = ${roundTo(l.stressIncreasePsf, 1)} psf, σ'p = ${roundTo(l.preconsolidationPsf ?? 0, 1)} psf (${l.branch === "virgin" ? "normally consolidated: Cc" : l.branch === "recompression" ? "stays below σ'p: Cr" : "passes σ'p: Cr then Cc"}); S = ${roundTo(ftToIn(l.settlementFt ?? 0), 3)} in`,
      cite: l.kind === "granular" ? [CONSOLIDATION_METHOD] : [CONSOLIDATION_METHOD, stressCite],
    });
    if (input && input.soil.kind === "clay" && input.soil.cr > input.soil.cc) issues.push({ severity: "warning", message: `${l.label}: Cr (${input.soil.cr}) is larger than Cc (${input.soil.cc}); check the values.`, cite: soilCite });
  });
  values.push({ key: "total_settlement", label: "Primary consolidation settlement, clay layers", value: r.totalFt === null ? null : roundTo(ftToIn(r.totalFt), 3), unit: "in", cite: allCites });
  if (r.totalFt === null) issues.push(notChecked("no layer is clay, so no primary consolidation is worked out. Use struct.geo_immediate_settlement for granular soil."));
  issues.push({
    severity: "info",
    message: "Primary consolidation at each layer's mid-depth under the footing's centre (split a thick layer for a closer answer). Secondary compression, time rate, neighbouring footings, rigidity and the depth correction are not part of this calc.",
    cite: [],
  });
  issues.push(licensedReviewIssue("Cc, Cr, e0, OCR, unit weights and the starting stress come from the geotechnical report and lab tests."));
  return { values, steps, issues, detail: r };
}

export const CONSOLIDATION_EXAMPLE: ConsolidationInput = {
  footing: { shape: "rectangular", width_ft: 6, length_ft: 6 },
  net_pressure_psf: 2000,
  distribution: "two_to_one",
  base_effective_stress_psf: 480,
  layers: [
    { label: "Sand", thickness_ft: 4, effective_unit_weight_pcf: 120, soil: { kind: "granular" } },
    { label: "Clay", thickness_ft: 10, effective_unit_weight_pcf: 60, soil: { kind: "clay", cc: 0.3, cr: 0.05, e0: 0.9, ocr: 1, source: "Synthetic lab values for the example (use the project's consolidation tests)" } },
  ],
};

export const CONSOLIDATION_CALC = defineCalc({
  id: CONSOLIDATION_CALC_ID,
  version: "1.0.0",
  domain: "struct",
  title: "Footing primary consolidation settlement",
  summary: "Primary consolidation of clay layers under a footing's centre, per layer at mid-depth with Cc, Cr, e0 and OCR (given with their source), the stress increase by the 2:1 method or Boussinesq. Granular layers are declared, never counted as zero.",
  codeFamily: null,
  needsModel: false,
  input: consolidationInputSchema,
  example: CONSOLIDATION_EXAMPLE,
  run: (input) => runConsolidation(input),
});

// ---------------------------------------------------------------------------

export const immediateSettlementInputSchema = z
  .object({
    /** Net pressure at the footing base, psf. */
    net_pressure_psf: z.number().finite().positive().max(1e6),
    /** The footing width the influence factor is stated for, ft (B, or B/2 if your source states it so). */
    width_ft: z.number().finite().positive().max(500),
    /** Soil elastic modulus Es, ksf. */
    elastic_modulus_ksf: sourced(z.number().finite().positive().max(1e6)),
    /** Poisson's ratio ν. */
    poisson_ratio: sourced(z.number().finite().min(0).max(0.5)),
    /** Influence factor I for the footing's shape, rigidity and the point checked, consistent with width_ft. */
    influence_factor: sourced(z.number().finite().positive().max(10)),
    /** Settlement the project allows, in. Without it the settlement is not compared. */
    allowable_settlement_in: sourced(z.number().finite().positive().max(100)).optional(),
  })
  .strict();
export type ImmediateSettlementInput = z.input<typeof immediateSettlementInputSchema>;

export interface ImmediateSettlementResult {
  readonly settlementIn: number;
  readonly utilisation: number | null;
}

export function immediateSettlement(i: z.output<typeof immediateSettlementInputSchema>): ImmediateSettlementResult {
  const esPsf = to(qty("area_load", i.elastic_modulus_ksf.value, "ksf"), "psf");
  const nu = i.poisson_ratio.value;
  const seFt = (i.net_pressure_psf * i.width_ft * (1 - nu * nu) * i.influence_factor.value) / esPsf;
  const seIn = ftToIn(seFt);
  return { settlementIn: seIn, utilisation: i.allowable_settlement_in ? seIn / i.allowable_settlement_in.value : null };
}

export function runImmediateSettlement(i: z.output<typeof immediateSettlementInputSchema>): CalcOutput<ImmediateSettlementResult> {
  const r = immediateSettlement(i);
  const given = [givenCite("Es", i.elastic_modulus_ksf, "design_criteria"), givenCite("ν", i.poisson_ratio, "design_criteria"), givenCite("I", i.influence_factor, "design_criteria")];
  const allowCite = i.allowable_settlement_in ? [ELASTIC_METHOD, givenCite("Allowable settlement", i.allowable_settlement_in, "design_criteria")] : [ELASTIC_METHOD];
  const values: CalcValueRow[] = [
    { key: "settlement", label: "Immediate settlement Se", value: roundTo(r.settlementIn, 3), unit: "in", cite: [ELASTIC_METHOD, ...given] },
    { key: "utilisation", label: "Settlement ÷ allowable", value: r.utilisation === null ? null : roundTo(r.utilisation, 3), unit: "ratio", cite: allowCite },
  ];
  const steps: CalcStepRow[] = [
    {
      label: "Elastic settlement",
      detail: `Se = q·B·(1 − ν²)·I/Es = ${i.net_pressure_psf} psf × ${i.width_ft} ft × (1 − ${i.poisson_ratio.value}²) × ${i.influence_factor.value} / ${i.elastic_modulus_ksf.value} ksf = ${roundTo(r.settlementIn, 3)} in`,
      cite: [ELASTIC_METHOD],
    },
  ];
  const issues: CalcIssueRow[] = [];
  if (r.utilisation === null) issues.push(notChecked("no allowable settlement was given, so the settlement is not compared. Give allowable_settlement_in with its source (the project criteria or the geotechnical report)."));
  else if (r.utilisation > 1) issues.push({ severity: "error", message: `The settlement is ${(r.utilisation * 100).toFixed(0)}% of the allowable`, cite: allowCite });
  issues.push({ severity: "info", message: "Elastic settlement of a uniform half-space under the footing; the influence factor carries the shape, rigidity and point. Layering, depth corrections and time-dependent settlement are not part of this calc.", cite: [] });
  issues.push(licensedReviewIssue("Es, ν and the influence factor come from the geotechnical report and the source you name."));
  return { values, steps, issues, detail: r };
}

export const IMMEDIATE_SETTLEMENT_EXAMPLE: ImmediateSettlementInput = {
  net_pressure_psf: 3000,
  width_ft: 6,
  elastic_modulus_ksf: { value: 300, source: "Synthetic soil value for the example (use the project's geotechnical report)" },
  poisson_ratio: { value: 0.3, source: "Synthetic soil value for the example (use the project's geotechnical report)" },
  influence_factor: { value: 1.12, source: "Flexible square footing, centre, stated for the full width B (example value; use your reference's chart or table)" },
  allowable_settlement_in: { value: 1, source: "Synthetic example criterion (use the project criteria)" },
};

export const IMMEDIATE_SETTLEMENT_CALC = defineCalc({
  id: IMMEDIATE_SETTLEMENT_CALC_ID,
  version: "1.0.0",
  domain: "struct",
  title: "Footing immediate (elastic) settlement",
  summary: "Elastic settlement Se = q·B·(1 − ν²)·I/Es from the net pressure, width, soil modulus and Poisson's ratio, with the influence factor given with its source; compared with an allowable only when one is given.",
  codeFamily: null,
  needsModel: false,
  input: immediateSettlementInputSchema,
  example: IMMEDIATE_SETTLEMENT_EXAMPLE,
  run: (input) => runImmediateSettlement(input),
});
