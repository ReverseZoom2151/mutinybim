/**
 * Mike's idea #325: the gaps of a rated door, stored on the door. The first step stores the bottom undercut, a length,
 * and says when a rated door has none. No limit is checked yet: the limits for a door's rating and listing come later,
 * from a table saved in the model, as the rating and exit checks read theirs.
 */
import type { BimElement } from "@permitzip/bim-kernel";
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
