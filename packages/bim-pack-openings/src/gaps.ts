/**
 * Mike's idea #325: the gaps of a rated door, stored on the door. The first step stores the bottom undercut, a length,
 * and says when a rated door has none. A read may compare an explicit firm
 * maximum for this door, but nothing here chooses a listing or code criterion.
 */
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { measure, type Measure } from "@permitzip/bim-units";
import { doorOf } from "./door-facts";
import { ratingState } from "./ratings";
import { toMillimetres } from "./units";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { RATED_DOOR_PARAMETER_SET_ID, UNDERCUT_KEY } from "./ids";

export const RATED_DOOR_PARAMETER_SET: PackParameterSet = {
  id: RATED_DOOR_PARAMETER_SET_ID,
  label: "Rated door gaps (Openings)",
  parameters: [
    {
      key: UNDERCUT_KEY,
      label: "Bottom undercut (Openings)",
      classes: ["arch.door"],
      valueType: "quantity",
      kind: "length",
      unit: "mm",
      group: "Openings",
      description: "The gap under the door's bottom edge, as built or specified. A fire-rated door without it is reported as not checked.",
    },
  ],
};

export type UndercutState = { readonly s: "unset" } | { readonly s: "bad"; readonly raw: string } | { readonly s: "ok"; readonly mm: number };

/** The bottom undercut stored on the door (instance value only). A value that isn't a length of 0 or more doesn't read. */
export function undercutOf(door: BimElement): UndercutState {
  const v = door.kind === "opening" ? door.values?.[UNDERCUT_KEY] : undefined;
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { s: "unset" };
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? { s: "ok", mm: v } : { s: "bad", raw: String(v) };
}

/** A maximum explicitly named for the selected door, not a built-in or stored code rule. */
export interface DeclaredUndercutMaximum {
  readonly value: number;
  readonly unit: string;
  readonly source: string;
}

export type UndercutReview =
  | { readonly status: "not_checked"; readonly reason: "rating_unavailable" | "measurement_missing" | "measurement_unreadable" | "no_declared_maximum" | "invalid_declared_maximum"; readonly measurement?: Measure }
  | { readonly status: "within_declared_maximum" | "exceeds_declared_maximum"; readonly measurement: Measure; readonly maximum: Measure; readonly source: string };

/** Read the instance only. An explicit comparison is about one measured edge, never a compliance verdict. */
export function reviewUndercut(model: ModelState, doorId: string, declared?: DeclaredUndercutMaximum): UndercutReview | null {
  const el = model.elements[doorId];
  const door = el && doorOf(el);
  if (!door) return null;
  if (ratingState(model.elements, door).s !== "rated") return { status: "not_checked", reason: "rating_unavailable" };
  const undercut = undercutOf(door);
  if (undercut.s === "unset") return { status: "not_checked", reason: "measurement_missing" };
  if (undercut.s === "bad") return { status: "not_checked", reason: "measurement_unreadable" };
  const measurement = measure("length", undercut.mm, "mm");
  if (!declared) return { status: "not_checked", reason: "no_declared_maximum", measurement };
  const source = declared.source.trim();
  const maxMm = declared.unit.trim() && Number.isFinite(declared.value) && declared.value >= 0 ? toMillimetres(declared.value, declared.unit) : null;
  if (!source || maxMm === null || !Number.isFinite(maxMm) || maxMm < 0) {
    return { status: "not_checked", reason: "invalid_declared_maximum", measurement };
  }
  return {
    status: undercut.mm > maxMm ? "exceeds_declared_maximum" : "within_declared_maximum",
    measurement, maximum: measure("length", maxMm, "mm"), source,
  };
}
