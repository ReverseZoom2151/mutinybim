import { fittingFamily, type FittingParamSpec, type ImportValue, type RunFitting } from "@permitzip/bim-kernel";
import { convert, type UnitCode } from "@permitzip/bim-units";
import { putParameterKey } from "./parameter-keys";
import type { PropertyBag, PropertyInput } from "./properties";

/**
 * A run fitting's make and settings in the file: one set, `MutinyBIM_Fitting`, with the library family's id as
 * `Family` and each setting under its label, a key beside each (`parameter-keys.ts`, as a part's values have) that
 * names the setting and the unit it stores a number in. A number is written as the measure it is: a length in the
 * project's length unit, an angle in its angle unit, a ratio as a ratio, a pressure and a gas input in the project's
 * pressure and power units, a count as a count.
 */
export const FITTING_SET = "MutinyBIM_Fitting";
const FAMILY = "Family";

/** The unit each kind of family setting stores its number in. */
const STORED: Readonly<Record<Extract<FittingParamSpec, { kind: "number" }>["unit"], UnitCode>> = { ratio: "1", deg: "deg", mm: "mm", count: "ea", in_wc: "in_wc", mbh: "MBH" };
/** Units IFC has no unit for, written in the SI unit of the same kind (the project's pressure and power units). */
const WRITTEN_AS: Partial<Record<UnitCode, UnitCode>> = { in_wc: "Pa", MBH: "W" };

/** Write a fitting's make and settings. Nothing when it names no make (a run routed before makes). */
export function putFittingMake(bag: PropertyBag, el: RunFitting): void {
  if (!el.family) return;
  bag.set(FITTING_SET, { kind: "text", name: FAMILY, value: el.family });
  const specs = fittingFamily(el.family)?.params ?? [];
  for (const [key, value] of Object.entries(el.params ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    const spec = specs.find((p) => p.key === key);
    const label = spec?.label ?? key;
    const unit = spec?.kind === "number" ? STORED[spec.unit] : undefined;
    let input: PropertyInput;
    if (typeof value === "number") {
      const as = unit ? WRITTEN_AS[unit] : undefined;
      input = { kind: "number", name: label, value: as && unit ? convert(value, unit, as) : value, ...(as || unit ? { unit: as ?? unit } : {}), ...(unit === "1" ? { measure: "IFCRATIOMEASURE" as const } : {}) };
    } else input = { kind: "text", name: label, value };
    const at = bag.put(null, input, FITTING_SET);
    putParameterKey(bag, at, { name: key, kind: spec?.kind ?? (typeof value === "number" ? "number" : "text"), ...(unit ? { unit } : {}), label });
  }
}

/** A fitting's make as the file names it, with the settings' values read from the same set; null when it names none. */
export function fittingMakeOf(sets: Readonly<Record<string, Readonly<Record<string, unknown>>>>, own: readonly ImportValue[]): { readonly family: string; readonly values: readonly ImportValue[] } | null {
  const family = sets[FITTING_SET]?.[FAMILY];
  if (typeof family !== "string" || family.trim() === "") return null;
  return { family: family.trim(), values: own.filter((v) => v.set === FITTING_SET) };
}
