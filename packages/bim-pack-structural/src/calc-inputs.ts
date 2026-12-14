import type { CalcOutput } from "@permitzip/bim-pack/runtime";
import { z } from "zod";

/**
 * What the lateral and geotechnical calcs share: a number taken from a code
 * table, a hazard map, a lab test or a geotechnical report always comes with
 * where it came from (`{ value, source }`), so no table value is ever built
 * in; and how a value that could not be worked out is reported (null, with a
 * "not checked" warning), never as zero or a pass.
 */

type Output = CalcOutput<unknown>;
export type CalcValueRow = Output["values"][number];
export type CalcCitation = CalcValueRow["cite"][number];
export type CalcStepRow = Output["steps"][number];
export type CalcIssueRow = Output["issues"][number];

/** A number and the table, map, test or report it was read from. The source is required: a bare number is refused. */
export const sourced = (n: z.ZodNumber) =>
  z
    .object({
      value: n,
      /** Where the number came from: "ASCE 7-22 Table 12.2-1, line C.1", "geotechnical report GR-1, Table 3", "lab test B-2 S-4". */
      source: z.string().trim().min(3, "Say where this value came from (a table, a map, a test or a report)").max(200),
    })
    .strict();

export interface Sourced {
  readonly value: number;
  readonly source: string;
}

/**
 * The citation for a value given with the inputs. "code" for a coefficient read
 * from a code table or map, "design_criteria" for a site, soil or project value.
 */
export function givenCite(symbol: string, given: Sourced, kind: "code" | "design_criteria"): CalcCitation {
  return {
    source: kind,
    code: "Given with the inputs",
    edition: null,
    clause: given.source,
    detail: `${symbol} = ${given.value}`,
    text: `${symbol} = ${given.value}, as given (source: ${given.source})`,
  };
}

/** Said on every run of these calcs: they are aids, not a sealed design. */
export function licensedReviewIssue(what: string): CalcIssueRow {
  return {
    severity: "info",
    message: `Needs licensed review: ${what} A licensed engineer must check the inputs, their sources and the result before it is used for design or permit.`,
    cite: [],
  };
}

/** A value that could not be worked out: null, never zero, and a warning that says what to give. */
export function notChecked(message: string): CalcIssueRow {
  return { severity: "warning", message: `Not checked: ${message}`, cite: [] };
}

/** The registry turns a thrown range error into a refusal. JSON would silently encode Infinity as null. */
export function roundTo(value: number, places: number): number {
  if (!Number.isFinite(value)) throw new RangeError("Result is outside the finite numeric range. Check the input magnitudes and units.");
  const scale = 10 ** places;
  const scaled = value * scale;
  return Number.isFinite(scaled) ? Math.round(scaled) / scale : value;
}

/** Preserve which side of the supplied limit the unrounded comparison found. */
export function reportedRatio(value: number | null): number | null {
  if (value === null) return null;
  const rounded = roundTo(value, 3);
  return rounded === 1 || rounded === 0 ? value : rounded;
}

/** A key-safe slug of a person's label ("Windward wall" → "windward_wall"). */
export function slug(label: string, fallback: string): string {
  const s = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
  return s.length > 0 ? s : fallback;
}
