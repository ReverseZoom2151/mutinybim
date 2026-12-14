import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { givenCite, licensedReviewIssue, notChecked, roundTo, sourced, type CalcCitation, type CalcIssueRow, type CalcValueRow } from "./calc-inputs";

/**
 * `struct.diaphragm_shear`: a flexible diaphragm spanning simply between two
 * lines of lateral support (shear walls or frames), loaded uniformly along
 * its span by a lateral force. Statics of the deep-beam analogy:
 *
 *   w = F/L;  R = F/2 at each supporting line;  v = R/b (plf);
 *   M = w·L²/8 = F·L/8;  chord force T = C = M/b
 *
 * with L the span between the supporting lines and b the depth of the
 * diaphragm (the distance between the chords, measured in the direction of
 * the force). A capacity is compared only when one is given with its source.
 */

export const DIAPHRAGM_SHEAR_CALC_ID = "struct.diaphragm_shear";

export const DIAPHRAGM_METHOD: CalcCitation = {
  source: "method",
  code: "Engineering statics",
  edition: null,
  clause: "flexible diaphragm as a simply supported deep beam",
  detail: "uniform lateral load w = F/L; R = wL/2; v = R/b; M = wL²/8; chord T = C = M/b",
  text: "Flexible diaphragm, simple-span deep-beam analogy: v = wL/(2b), chord force = wL²/(8b)",
};

export const diaphragmShearInputSchema = z
  .object({
    /** The lateral force on the diaphragm, lbf, spread evenly along its span. */
    force_lbf: z.number().finite().positive().max(1e9),
    /** Span between the two supporting lines, ft (perpendicular to the force). */
    span_ft: z.number().finite().positive().max(5000),
    /** Diaphragm depth between the chords, ft (parallel to the force). */
    depth_ft: z.number().finite().positive().max(5000),
    /** Allowable or design unit shear of the diaphragm, plf, at the same load level as the force. Without it the capacity is not checked. */
    capacity_plf: sourced(z.number().finite().positive().max(1e6)).optional(),
  })
  .strict();
export type DiaphragmShearInput = z.input<typeof diaphragmShearInputSchema>;

export interface DiaphragmShearResult {
  readonly uniformPlf: number;
  readonly reactionLbf: number;
  readonly unitShearPlf: number;
  readonly momentLbfFt: number;
  readonly chordForceLbf: number;
  /** v ÷ capacity; null when no capacity was given. */
  readonly utilisation: number | null;
}

export function diaphragmShear(i: z.output<typeof diaphragmShearInputSchema>): DiaphragmShearResult {
  const w = i.force_lbf / i.span_ft;
  const reaction = i.force_lbf / 2;
  const v = reaction / i.depth_ft;
  const moment = (w * i.span_ft * i.span_ft) / 8;
  return { uniformPlf: w, reactionLbf: reaction, unitShearPlf: v, momentLbfFt: moment, chordForceLbf: moment / i.depth_ft, utilisation: i.capacity_plf ? v / i.capacity_plf.value : null };
}

export function runDiaphragmShear(i: z.output<typeof diaphragmShearInputSchema>): CalcOutput<DiaphragmShearResult> {
  const r = diaphragmShear(i);
  const cite = [DIAPHRAGM_METHOD];
  const capCite = i.capacity_plf ? [DIAPHRAGM_METHOD, givenCite("Diaphragm capacity", i.capacity_plf, "code")] : cite;
  const values: CalcValueRow[] = [
    { key: "uniform_load", label: "Lateral load along the span w", value: roundTo(r.uniformPlf, 1), unit: "plf", cite },
    { key: "reaction", label: "Reaction at each supporting line", value: roundTo(r.reactionLbf, 1), unit: "lbf", cite },
    { key: "unit_shear", label: "Unit shear at the supporting lines v", value: roundTo(r.unitShearPlf, 1), unit: "plf", cite },
    { key: "max_moment", label: "Diaphragm moment at midspan", value: roundTo(r.momentLbfFt, 0), unit: "lbf.ft", cite },
    { key: "chord_force", label: "Chord force (tension and compression) at midspan", value: roundTo(r.chordForceLbf, 1), unit: "lbf", cite },
    { key: "utilisation", label: "Unit shear ÷ capacity", value: r.utilisation === null ? null : roundTo(r.utilisation, 3), unit: "ratio", cite: capCite },
  ];
  const steps = [
    { label: "Load", detail: `w = F/L = ${i.force_lbf} lbf / ${i.span_ft} ft = ${roundTo(r.uniformPlf, 1)} plf`, cite },
    { label: "Shear", detail: `R = F/2 = ${roundTo(r.reactionLbf, 1)} lbf; v = R/b = ${roundTo(r.reactionLbf, 1)} / ${i.depth_ft} ft = ${roundTo(r.unitShearPlf, 1)} plf`, cite },
    { label: "Chord", detail: `M = wL²/8 = ${roundTo(r.momentLbfFt, 0)} lbf·ft; chord force = M/b = ${roundTo(r.chordForceLbf, 1)} lbf`, cite },
  ];
  const issues: CalcIssueRow[] = [];
  if (r.utilisation === null) issues.push(notChecked("no diaphragm capacity was given, so the unit shear is not compared with one. Give capacity_plf with its source (a design table or test report for the deck or sheathing)."));
  else if (r.utilisation > 1) issues.push({ severity: "error", message: `The unit shear is ${(r.utilisation * 100).toFixed(0)}% of the capacity given`, cite: capCite });
  issues.push({
    severity: "info",
    message: "A flexible diaphragm on two supporting lines with the load spread evenly. Rigid or semi-rigid distribution and torsion (ASCE 7-22 §12.3.1, §12.8.4), openings, collectors and the diaphragm design force (§12.10) are not part of this calc; F is the force you give.",
    cite: [],
  });
  issues.push(licensedReviewIssue("the force, geometry and any capacity are yours."));
  return { values, steps, issues, detail: r };
}

export const DIAPHRAGM_SHEAR_EXAMPLE: DiaphragmShearInput = {
  force_lbf: 24000,
  span_ft: 60,
  depth_ft: 30,
  capacity_plf: { value: 530, source: "Synthetic example capacity (use the deck or sheathing design table for the project)" },
};

export const DIAPHRAGM_SHEAR_CALC = defineCalc({
  id: DIAPHRAGM_SHEAR_CALC_ID,
  version: "1.0.0",
  domain: "struct",
  title: "Diaphragm unit shear and chord force",
  summary: "A flexible diaphragm spanning between two lines of lateral support under a lateral force spread along its span: reaction and unit shear (plf) at each line, midspan moment and chord force; compared with a capacity only when one is given with its source.",
  codeFamily: null,
  needsModel: false,
  input: diaphragmShearInputSchema,
  example: DIAPHRAGM_SHEAR_EXAMPLE,
  run: (input) => runDiaphragmShear(input),
});
