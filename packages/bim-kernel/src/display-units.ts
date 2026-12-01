import { formatter, PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES, type Formatter } from "@permitzip/bim-units";
import type { ModelSettings } from "./types";

/**
 * Lengths in the sentences a person reads: refusals, problems, check
 * messages. One way to turn a length into text, in the units the model is
 * shown in, so a refusal never mixes millimetres with feet or prints a
 * float tail (#257).
 *
 * The model's choice is `settings.unitSystem`; a model without one (and a
 * caller without a model) reads in feet and inches, as `DEFAULT_SETTINGS`
 * does. Structured fields beside a sentence keep millimetres.
 */
export type UnitSystem = "imperial" | "metric";

export const UNIT_SYSTEMS: readonly UnitSystem[] = ["imperial", "metric"];

export const DEFAULT_UNIT_SYSTEM: UnitSystem = "imperial";

/** The units a model is shown in: its settings' `unitSystem`, feet and inches when it has none. */
export function unitSystemOf(source: { readonly settings?: Partial<ModelSettings> } | Partial<ModelSettings> | null | undefined): UnitSystem {
  if (!source) return DEFAULT_UNIT_SYSTEM;
  const settings: Partial<ModelSettings> | undefined = "settings" in source ? (source as { settings?: Partial<ModelSettings> }).settings : (source as Partial<ModelSettings>);
  const u = settings?.unitSystem;
  return u === "metric" || u === "imperial" ? u : DEFAULT_UNIT_SYSTEM;
}

const SI_PER_MM = 1e-3;

const LENGTH: Record<UnitSystem, Formatter> = {
  // Feet and inches to 1/16", as a dimension prints it: 6'-0", 0'-1 15/16".
  imperial: formatter("length", PROFILE_US_FEET_INCHES),
  // Whole millimetres: 1 829 mm.
  metric: formatter("length", PROFILE_METRIC_MM),
};

const decimalInches = formatter("length", PROFILE_US_FEET_INCHES, { unit: "in", format: "inches_fraction", precision: { kind: "decimals", digits: 3 } });

const FINE: Record<UnitSystem, Formatter> = {
  // Below what 1/16" shows (a connector tolerance): decimal inches, trailing zeros dropped (0.02").
  imperial: (si) => decimalInches(si).replace(/\.?0+"$/, '"'),
  metric: formatter("length", PROFILE_METRIC_MM, { precision: { kind: "decimals", digits: 1 }, trimZeros: true }),
};

const PAPER: Record<UnitSystem, Formatter> = {
  // On a sheet, inches to 1/16": 36", 24 1/2".
  imperial: formatter("length", PROFILE_US_FEET_INCHES, { unit: "in", format: "inches_fraction", precision: { kind: "fraction", denominator: 16 } }),
  metric: formatter("length", PROFILE_METRIC_MM),
};

/** A length in mm as a sentence prints it: `6'-0"` in feet and inches, `1 829 mm` in metric. */
export function lengthText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return LENGTH[units](mm * SI_PER_MM);
}

/** A small length where a tolerance matters: `0.02"` or `0.5 mm`. */
export function fineLengthText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return FINE[units](mm * SI_PER_MM);
}

/** A length on a sheet: `36"` or `914 mm`. */
export function paperLengthText(mm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  return PAPER[units](mm * SI_PER_MM);
}

const METRIC_NUMBER = formatter("length", PROFILE_METRIC_MM, { label: "none" });

/** A sheet or frame size: `36" x 24"` or `914 x 610 mm` (one unit mark in metric, as a sheet size is written). */
export function paperSizeText(xMm: number, yMm: number, units: UnitSystem = DEFAULT_UNIT_SYSTEM): string {
  if (units === "metric") return `${METRIC_NUMBER(xMm * SI_PER_MM)} x ${paperLengthText(yMm, units)}`;
  return `${paperLengthText(xMm, units)} x ${paperLengthText(yMm, units)}`;
}
