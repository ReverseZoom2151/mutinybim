import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { qty, to } from "@permitzip/bim-units";
import { z } from "zod";
import { givenCite, licensedReviewIssue, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcStepRow, type CalcValueRow } from "./calc-inputs";

/**
 * `struct.shear_wall_unit_shear`: a wall line's shear shared by its
 * full-height segments in proportion to their length, and each segment's
 * overturning and hold-down force by statics:
 *
 *   v = V/ΣL (plf);  V_i = v·L_i;  M_OT = V_i·h;
 *   M_R = k·w_D·L_i²/2  (dead load on the segment, factor k as given);
 *   d = L_i − 2·inset;  T = (M_OT − M_R)/d, and no net uplift when T ≤ 0.
 *
 * The dead-load factor k comes from the load combination in use (an input
 * with its source); without a dead load no resisting moment is counted.
 */

export const SHEAR_WALL_CALC_ID = "struct.shear_wall_unit_shear";

export const SHEAR_WALL_METHOD: CalcCitation = {
  source: "method",
  code: "Engineering statics",
  edition: null,
  clause: "segmented shear wall, shear by segment length, overturning about the compression chord",
  detail: "v = V/ΣL; M_OT = v·L·h; M_R = k·w·L²/2; T = (M_OT − M_R)/d",
  text: "Segmented shear wall statics: v = V/ΣL, hold-down T = (v·L·h − k·w·L²/2)/d",
};

export const shearWallInputSchema = z
  .object({
    /** Shear delivered to the wall line, lbf, at the load level you design to. */
    shear_lbf: z.number().finite().positive().max(1e9),
    /** Wall height from the base to where the shear is applied, ft. */
    height_ft: z.number().finite().positive().max(200),
    /** The line's full-height segments that resist the shear. */
    segments: z
      .array(z.object({ label: z.string().trim().max(40).optional(), length_ft: z.number().finite().positive().max(1000) }).strict())
      .min(1)
      .max(50),
    /** From each end of a segment to the hold-down or chord centroid, in. */
    holddown_inset_in: z.number().finite().min(0).max(48),
    /** Uniform dead load on the wall that resists overturning, plf. Leave out to count no resisting moment. */
    dead_load_plf: z.number().finite().positive().max(1e6).optional(),
    /** The factor on that dead load from the load combination in use (0.6 in ASD 0.6D + 0.6W, for example). Required with a dead load. */
    dead_load_factor: sourced(z.number().finite().positive().max(1.5)).optional(),
    /** Allowable or design unit shear of the wall, plf. Without it the capacity is not checked. */
    capacity_plf: sourced(z.number().finite().positive().max(1e6)).optional(),
  })
  .strict()
  .refine((i) => i.dead_load_plf === undefined || i.dead_load_factor !== undefined, {
    message: "A dead load needs the factor the load combination puts on it (dead_load_factor, with its source)",
    path: ["dead_load_factor"],
  });
export type ShearWallInput = z.input<typeof shearWallInputSchema>;

export interface ShearWallSegmentResult {
  readonly label: string;
  readonly lengthFt: number;
  readonly shearLbf: number;
  readonly overturningLbfFt: number;
  /** null when no dead load was given (none counted). */
  readonly resistingLbfFt: number | null;
  readonly armFt: number;
  /** Hold-down tension, lbf; 0 when the dead load holds the segment down. null when the arm is not positive. */
  readonly holdDownLbf: number | null;
  readonly aspectRatio: number;
}

export interface ShearWallResult {
  readonly unitShearPlf: number;
  readonly totalLengthFt: number;
  readonly segments: readonly ShearWallSegmentResult[];
  readonly utilisation: number | null;
}

export function shearWall(i: z.output<typeof shearWallInputSchema>): ShearWallResult {
  const total = i.segments.reduce((s, seg) => s + seg.length_ft, 0);
  const v = i.shear_lbf / total;
  const insetFt = to(qty("length", i.holddown_inset_in, "in"), "ft");
  const k = i.dead_load_factor?.value;
  const segments = i.segments.map((seg, n): ShearWallSegmentResult => {
    const L = seg.length_ft;
    const shear = v * L;
    const mOt = shear * i.height_ft;
    const mR = i.dead_load_plf !== undefined && k !== undefined ? (k * i.dead_load_plf * L * L) / 2 : null;
    const arm = L - 2 * insetFt;
    const holdDown = arm > 0 ? Math.max(0, (mOt - (mR ?? 0)) / arm) : null;
    return { label: seg.label ?? `Segment ${n + 1}`, lengthFt: L, shearLbf: shear, overturningLbfFt: mOt, resistingLbfFt: mR, armFt: arm, holdDownLbf: holdDown, aspectRatio: i.height_ft / L };
  });
  return { unitShearPlf: v, totalLengthFt: total, segments, utilisation: i.capacity_plf ? v / i.capacity_plf.value : null };
}

export function runShearWall(i: z.output<typeof shearWallInputSchema>): CalcOutput<ShearWallResult> {
  const r = shearWall(i);
  const cite = [SHEAR_WALL_METHOD];
  const kCite = i.dead_load_factor ? [SHEAR_WALL_METHOD, givenCite("Dead-load factor", i.dead_load_factor, "code")] : cite;
  const capCite = i.capacity_plf ? [SHEAR_WALL_METHOD, givenCite("Wall capacity", i.capacity_plf, "code")] : cite;
  const values: CalcValueRow[] = [
    { key: "unit_shear", label: "Unit shear v = V/ΣL", value: roundTo(r.unitShearPlf, 1), unit: "plf", cite },
    { key: "utilisation", label: "Unit shear ÷ capacity", value: r.utilisation === null ? null : roundTo(r.utilisation, 3), unit: "ratio", cite: capCite },
  ];
  const steps: CalcStepRow[] = [{ label: "Unit shear", detail: `v = ${i.shear_lbf} lbf / ${r.totalLengthFt} ft = ${roundTo(r.unitShearPlf, 1)} plf`, cite }];
  const issues: CalcIssueRow[] = [];
  r.segments.forEach((s, n) => {
    const k = `segment_${n + 1}`;
    values.push(
      { key: `${k}_shear`, label: `${s.label}: shear`, value: roundTo(s.shearLbf, 1), unit: "lbf", cite },
      { key: `${k}_overturning`, label: `${s.label}: overturning moment`, value: roundTo(s.overturningLbfFt, 0), unit: "lbf.ft", cite },
      { key: `${k}_resisting`, label: `${s.label}: dead-load resisting moment`, value: s.resistingLbfFt === null ? null : roundTo(s.resistingLbfFt, 0), unit: "lbf.ft", cite: kCite },
      { key: `${k}_holddown`, label: `${s.label}: hold-down tension`, value: s.holdDownLbf === null ? null : roundTo(s.holdDownLbf, 1), unit: "lbf", cite: kCite },
      { key: `${k}_aspect_ratio`, label: `${s.label}: height ÷ length`, value: roundTo(s.aspectRatio, 3), unit: "ratio", cite },
    );
    steps.push({
      label: s.label,
      detail: `V = ${roundTo(s.shearLbf, 1)} lbf; M_OT = V·h = ${roundTo(s.overturningLbfFt, 0)} lbf·ft; ${s.resistingLbfFt === null ? "no dead load given, so no resisting moment counted" : `M_R = k·w·L²/2 = ${roundTo(s.resistingLbfFt, 0)} lbf·ft`}; d = ${roundTo(s.armFt, 3)} ft; ${s.holdDownLbf === null ? "no hold-down force: the arm is not positive" : s.holdDownLbf === 0 ? "T ≤ 0: no net uplift" : `T = ${roundTo(s.holdDownLbf, 1)} lbf`}`,
      cite: kCite,
    });
    if (s.holdDownLbf === null) issues.push({ severity: "error", message: `${s.label} is ${s.lengthFt} ft long, too short for hold-downs ${i.holddown_inset_in} in from each end: its hold-down force can't be worked out`, cite });
  });
  if (i.dead_load_plf === undefined) issues.push({ severity: "info", message: "No dead load was given, so no resisting moment is counted: the hold-down forces are the full overturning (conservative).", cite: [] });
  if (r.utilisation === null) issues.push(notChecked("no wall capacity was given, so the unit shear is not compared with one. Give capacity_plf with its source (the sheathing and nailing design table for the project)."));
  else if (r.utilisation > 1) issues.push({ severity: "error", message: `The unit shear is ${(r.utilisation * 100).toFixed(0)}% of the capacity given`, cite: capCite });
  issues.push({
    severity: "info",
    message: "Shear shared by segment length and each segment's hold-down by statics. Aspect-ratio limits and their capacity reductions, perforated or force-transfer walls, compression chord and sill bearing, drift and anchor bolt design are not checked.",
    cite: [],
  });
  issues.push(licensedReviewIssue("the shear, geometry, dead-load factor and any capacity are yours."));
  return { values, steps, issues, detail: r };
}

export const SHEAR_WALL_EXAMPLE: ShearWallInput = {
  shear_lbf: 6000,
  height_ft: 9,
  segments: [
    { label: "Wall A", length_ft: 10 },
    { label: "Wall B", length_ft: 5 },
  ],
  holddown_inset_in: 3,
  dead_load_plf: 200,
  dead_load_factor: { value: 0.6, source: "ASCE 7-22 §2.4.1 ASD combination 0.6D + 0.6W (example)" },
  capacity_plf: { value: 490, source: "Synthetic example capacity (use the sheathing and nailing design table for the project)" },
};

export const SHEAR_WALL_CALC = defineCalc({
  id: SHEAR_WALL_CALC_ID,
  version: "1.0.0",
  domain: "struct",
  title: "Shear wall unit shear and hold-down force",
  summary: "A wall line's unit shear (plf) shared by its full-height segments by length, and each segment's overturning moment, dead-load resisting moment (factor given with its source) and hold-down tension; compared with a capacity only when one is given.",
  codeFamily: null,
  needsModel: false,
  input: shearWallInputSchema,
  example: SHEAR_WALL_EXAMPLE,
  run: (input) => runShearWall(input),
});
