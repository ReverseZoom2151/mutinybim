import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { givenCite, licensedReviewIssue, notChecked, roundTo, slug, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";

/**
 * `struct.asce7_wind_mwfrs_directional`: velocity pressure and main
 * wind-force resisting system design pressures by the directional procedure
 * of ASCE/SEI 7-22 Chapter 27 (Part 1, enclosed and partially enclosed
 * buildings).
 *
 *   qz = 0.00256·Kz·Kzt·Ke·V²  (psf, V in mph)            Eq. 26.10-1
 *   p  = q·Kd·G·Cp − qi·Kd·(GCpi)                         Eq. 27.3-1
 *
 * with q = qz for the windward wall at height z and q = qh elsewhere, and
 * qi = qh. In ASCE 7-22 Kd sits in the pressure equation, not in qz.
 *
 * Every coefficient is an input with its source: V from the wind speed map
 * or hazard tool, Kz and Kh, Kd, Kzt, Ke, G, each surface's Cp and GCpi from
 * the standard's tables and figures. None are built in.
 */

export const WIND_MWFRS_CALC_ID = "struct.asce7_wind_mwfrs_directional";

const asce = (clause: string, detail: string): CalcCitation => ({ source: "code", code: "ASCE/SEI 7", edition: "7-22", clause, detail, text: `ASCE 7-22 ${clause}: ${detail}` });

export const WIND_QZ = asce("§26.10.2, Eq. 26.10-1", "velocity pressure qz = 0.00256·Kz·Kzt·Ke·V² (psf)");
export const WIND_P = asce("§27.3.1, Eq. 27.3-1", "MWFRS design pressure p = q·Kd·G·Cp − qi·Kd·(GCpi), qi = qh");

const surfaceSchema = z
  .object({
    /** "Windward wall", "Leeward wall", "Side wall", "Roof, 0 to h/2". */
    name: z.string().trim().min(1).max(60),
    /** External pressure coefficient (negative is suction). */
    cp: sourced(z.number().finite().min(-5).max(5)),
    /** "z": windward wall, pressure at each height given and at h. "h": every other surface, at h. */
    at: z.enum(["z", "h"]),
  })
  .strict();

export const windMwfrsInputSchema = z
  .object({
    /** Basic wind speed V, mph: the site's value for the risk category. */
    v_mph: sourced(z.number().finite().positive().max(300)),
    /** Wind directionality factor Kd. */
    kd: sourced(z.number().finite().positive().max(1.5)),
    /** Topographic factor Kzt. */
    kzt: sourced(z.number().finite().positive().max(5)),
    /** Ground elevation factor Ke. */
    ke: sourced(z.number().finite().positive().max(1.5)),
    /** Gust-effect factor G. */
    g: sourced(z.number().finite().positive().max(3)),
    /** Mean roof height h, ft. */
    h_ft: z.number().finite().positive().max(3000),
    /** Kh: the velocity pressure exposure coefficient at h. */
    kh: sourced(z.number().finite().positive().max(5)),
    /** Heights on the windward wall to evaluate, each with Kz there. */
    heights: z
      .array(z.object({ z_ft: z.number().finite().positive().max(3000), kz: sourced(z.number().finite().positive().max(5)) }).strict())
      .max(40)
      .default([]),
    /** Internal pressure coefficient (GCpi), as a magnitude: both +GCpi and −GCpi are applied. Without it, net pressures are not checked. */
    gcpi: sourced(z.number().finite().min(0).max(2)).optional(),
    surfaces: z.array(surfaceSchema).min(1).max(20),
  })
  .strict();
export type WindMwfrsInput = z.input<typeof windMwfrsInputSchema>;

export interface WindPressureRow {
  readonly surface: string;
  /** Its place in the inputs' surfaces. */
  readonly surfaceIndex: number;
  /** Height the pressure is evaluated at, ft (h for leeward, side and roof surfaces). */
  readonly zFt: number;
  readonly qPsf: number;
  /** q·Kd·G·Cp, psf. */
  readonly externalPsf: number;
  /** Net with +GCpi and with −GCpi; null when GCpi wasn't given. */
  readonly netPositiveInternalPsf: number | null;
  readonly netNegativeInternalPsf: number | null;
}

export interface WindMwfrsResult {
  readonly qhPsf: number;
  readonly qz: readonly { readonly zFt: number; readonly qzPsf: number }[];
  readonly pressures: readonly WindPressureRow[];
}

/** qz at a height from its Kz, psf (V in mph). */
export function velocityPressurePsf(kz: number, kzt: number, ke: number, vMph: number): number {
  return 0.00256 * kz * kzt * ke * vMph * vMph;
}

export function windMwfrs(i: z.output<typeof windMwfrsInputSchema>): WindMwfrsResult {
  const v = i.v_mph.value;
  const qh = velocityPressurePsf(i.kh.value, i.kzt.value, i.ke.value, v);
  const qz = i.heights.map((h) => ({ zFt: h.z_ft, qzPsf: velocityPressurePsf(h.kz.value, i.kzt.value, i.ke.value, v) }));
  const kd = i.kd.value;
  const g = i.g.value;
  const gcpi = i.gcpi?.value;
  const row = (surface: string, surfaceIndex: number, zFt: number, q: number, cp: number): WindPressureRow => {
    const external = q * kd * g * cp;
    const internal = gcpi === undefined ? null : qh * kd * gcpi;
    return { surface, surfaceIndex, zFt, qPsf: q, externalPsf: external, netPositiveInternalPsf: internal === null ? null : external - internal, netNegativeInternalPsf: internal === null ? null : external + internal };
  };
  const pressures: WindPressureRow[] = [];
  i.surfaces.forEach((s, n) => {
    if (s.at === "z") for (const h of qz) pressures.push(row(s.name, n, h.zFt, h.qzPsf, s.cp.value));
    pressures.push(row(s.name, n, i.h_ft, qh, s.cp.value));
  });
  return { qhPsf: qh, qz, pressures };
}

type Output = CalcOutput<WindMwfrsResult>;

export function runWindMwfrs(i: z.output<typeof windMwfrsInputSchema>): Output {
  const r = windMwfrs(i);
  const common = [givenCite("V", i.v_mph, "design_criteria"), givenCite("Kzt", i.kzt, "code"), givenCite("Ke", i.ke, "code")];
  const kdG = [givenCite("Kd", i.kd, "code"), givenCite("G", i.g, "code")];
  const gcpiCite = i.gcpi ? [givenCite("GCpi", i.gcpi, "code")] : [];
  const values: CalcValueRow[] = [{ key: "qh", label: `Velocity pressure qh at h = ${i.h_ft} ft`, value: roundTo(r.qhPsf, 2), unit: "psf", cite: [WIND_QZ, givenCite("Kh", i.kh, "code"), ...common] }];
  i.heights.forEach((h, n) => {
    values.push({ key: `qz_${n + 1}`, label: `Velocity pressure qz at z = ${h.z_ft} ft`, value: roundTo(r.qz[n]?.qzPsf ?? Number.NaN, 2), unit: "psf", cite: [WIND_QZ, givenCite(`Kz at ${h.z_ft} ft`, h.kz, "code"), ...common] });
  });
  const seen = new Map<string, number>();
  for (const p of r.pressures) {
    const surface = i.surfaces[p.surfaceIndex];
    const cpCite = surface ? [givenCite(`Cp (${surface.name})`, surface.cp, "code")] : [];
    const base = `${slug(p.surface, "surface")}_${roundTo(p.zFt, 2).toString().replace(".", "_")}ft`;
    const count = (seen.get(base) ?? 0) + 1;
    seen.set(base, count);
    const key = count > 1 ? `${base}_${count}` : base;
    const where = `${p.surface} at ${roundTo(p.zFt, 2)} ft`;
    values.push({ key: `pe_${key}`, label: `${where}, external q·Kd·G·Cp`, value: roundTo(p.externalPsf, 2), unit: "psf", cite: [WIND_P, ...kdG, ...cpCite] });
    values.push({ key: `p_${key}_pos_gcpi`, label: `${where}, net with +GCpi`, value: p.netPositiveInternalPsf === null ? null : roundTo(p.netPositiveInternalPsf, 2), unit: "psf", cite: [WIND_P, ...kdG, ...cpCite, ...gcpiCite] });
    values.push({ key: `p_${key}_neg_gcpi`, label: `${where}, net with −GCpi`, value: p.netNegativeInternalPsf === null ? null : roundTo(p.netNegativeInternalPsf, 2), unit: "psf", cite: [WIND_P, ...kdG, ...cpCite, ...gcpiCite] });
  }
  const steps: CalcStepRow[] = [
    { label: "Velocity pressure", detail: `qh = 0.00256 × ${i.kh.value} × ${i.kzt.value} × ${i.ke.value} × ${i.v_mph.value}² = ${roundTo(r.qhPsf, 2)} psf; qz the same with Kz at each height given`, cite: [WIND_QZ] },
    {
      label: "Design pressure",
      detail: `p = q·Kd·G·Cp − qh·Kd·(±GCpi) with Kd = ${i.kd.value}, G = ${i.g.value}${i.gcpi ? `, GCpi = ±${i.gcpi.value}` : ""}; the windward wall at each height (q = qz) and at h, every other surface at h`,
      cite: [WIND_P],
    },
  ];
  const issues: CalcIssueRow[] = [];
  if (!i.gcpi) issues.push(notChecked("GCpi was not given, so net pressures (external less internal) are null. Give gcpi with its source (ASCE 7-22 Table 26.13-1 for the enclosure class)."));
  if (!i.surfaces.some((s) => s.at === "z")) issues.push({ severity: "info", message: "No surface is marked windward (at: \"z\"), so no pressure varies with height.", cite: [] });
  if (i.surfaces.some((s) => s.at === "z") && i.heights.length === 0) issues.push({ severity: "info", message: "No windward heights were given, so the windward wall is evaluated at h only. Give heights with Kz to see qz down the wall.", cite: [] });
  issues.push({
    severity: "info",
    message: "Directional procedure pressures only: the minimum design wind load (§27.1.5), the load cases of Figure 27.3-8, roof overhangs, parapets, components and cladding, and load combinations are not applied.",
    cite: [],
  });
  issues.push(licensedReviewIssue("V, Kz, Kh, Kd, Kzt, Ke, G, Cp and GCpi are read from the site and ASCE 7-22 by you; none are built in."));
  return { values, steps, issues, detail: r };
}

const SRC = (what: string) => `${what} (example value; read it for the project)`;

export const WIND_MWFRS_EXAMPLE: WindMwfrsInput = {
  v_mph: { value: 115, source: SRC("Basic wind speed for the site and risk category") },
  kd: { value: 0.85, source: SRC("ASCE 7-22 Table 26.6-1, buildings, MWFRS") },
  kzt: { value: 1.0, source: SRC("ASCE 7-22 §26.8, no topographic effect") },
  ke: { value: 1.0, source: SRC("ASCE 7-22 Table 26.9-1") },
  g: { value: 0.85, source: SRC("ASCE 7-22 §26.11.1, rigid building") },
  h_ft: 30,
  kh: { value: 0.98, source: SRC("ASCE 7-22 Table 26.10-1 at h for the exposure") },
  heights: [{ z_ft: 15, kz: { value: 0.85, source: SRC("ASCE 7-22 Table 26.10-1 at 15 ft for the exposure") } }],
  gcpi: { value: 0.18, source: SRC("ASCE 7-22 Table 26.13-1, enclosed building") },
  surfaces: [
    { name: "Windward wall", cp: { value: 0.8, source: SRC("ASCE 7-22 Figure 27.3-1, windward wall") }, at: "z" },
    { name: "Leeward wall", cp: { value: -0.5, source: SRC("ASCE 7-22 Figure 27.3-1, leeward wall for the plan ratio") }, at: "h" },
  ],
};

export const WIND_MWFRS_CALC = defineCalc({
  id: WIND_MWFRS_CALC_ID,
  version: "1.0.0",
  domain: "struct",
  title: "Wind MWFRS pressures, directional procedure (ASCE 7-22 Ch. 27)",
  summary: "Velocity pressure qz = 0.00256·Kz·Kzt·Ke·V² at h and at windward heights, and each surface's external and net design pressure p = q·Kd·G·Cp − qi·Kd·(±GCpi). V and every coefficient are inputs with their sources; none are built in.",
  codeFamily: null,
  needsModel: false,
  input: windMwfrsInputSchema,
  example: WIND_MWFRS_EXAMPLE,
  run: (input) => runWindMwfrs(input),
});
