/**
 * Every id the Openings add-on owns, in one place: the pack, its door field, its catalog record types,
 * its schedules and its lint rules. Stored ids are frozen once a model holds them.
 */

import { GATE_KEYS, type GateKey } from "./library/opening";

export const PACK_ID = "openings";
export const PACK_VERSION = "0.11.0";

/** The door field holding the id of a hardware-set record (instance value only). */
export const HARDWARE_SET_KEY = "openings.hardware_set";
export const PARAMETER_SET_ID = "openings.door_hardware";

/** Catalog record types and their id prefixes. */
export const HARDWARE_SET_TYPE = "openings.hardware_set";
export const HARDWARE_SET_PREFIX = "openings_hw";
export const RATING_TABLE_TYPE = "openings.rating_table";
export const RATING_TABLE_PREFIX = "openings_rt";
export const RATING_TABLE_SLOT = "openings.fire_rating_matrix";
export const RATING_TABLE_WALL_COLUMN = "wall_rating_hr";
export const RATING_TABLE_DOOR_COLUMN = "min_door_rating_hr";
/**
 * Idea 326: an optional rating-table column, the largest vision lite area a door in a wall of the row's rating may have
 * (an area; m2 unless the column names another unit). The designer saves the numbers; the add-on ships none.
 */
export const RATING_TABLE_LITE_COLUMN = "max_lite_area";
export const GLAZING_TYPE_KEY = "openings.glazing_type";
export const TEMPERATURE_RISE_KEY = "openings.temperature_rise";
export const EXIT_ENCLOSURE_KEY = "openings.exit_enclosure";
/** Idea 326: the door's vision lite area, all leaves together, as the designer supplies it (m2). */
export const LITE_AREA_KEY = "openings.lite_area";

/** OP-7: exit door fields and the exit table record. */
export const OCCUPANT_LOAD_KEY = "openings.occupant_load";
export const EGRESS_DIRECTION_KEY = "openings.egress_direction";
/**
 * Batch 12: the door's exit designation (Yes or No). Left blank, a door with an occupant load is an exit door, as
 * OP-7 marked it.
 */
export const EGRESS_DOOR_KEY = "openings.egress_door";
export const EXIT_PARAMETER_SET_ID = "openings.exit_door";
/** Idea 354: the door's lock function, a typed choice. */
export const LOCK_FUNCTION_KEY = "openings.lock_function";
/** Idea 354: the designer's lock-function table: the functions each space use expects. */
export const LOCK_TABLE_TYPE = "openings.lock_function_table";
export const LOCK_TABLE_PREFIX = "openings_lf";
export const LOCK_TABLE_SLOT = "openings.lock_function_matrix";
export const LOCK_TABLE_USE_COLUMN = "space_use";
export const LOCK_TABLE_FUNCTION_COLUMN = "lock_function";
/** Idea 367: which face of the wall at a door is the secure one, in swing-direction terms (INWARD or OUTWARD). */
export const SECURE_SIDE_KEY = "openings.secure_side";
export const EXIT_TABLE_TYPE = "openings.egress_table";
export const EXIT_TABLE_PREFIX = "openings_et";
export const EXIT_TABLE_SLOT = "openings.exit_door_matrix";
export const EXIT_TABLE_LOAD_COLUMN = "min_occupants";
export const EXIT_TABLE_WIDTH_COLUMN = "min_clear_width_mm";
export const EXIT_TABLE_SWING_COLUMN = "swing_with_egress";
/** Batch 8: an optional column, the deduction from a door's nominal width to its clear width, per row. */
export const EXIT_TABLE_DEDUCTION_COLUMN = "clear_width_deduction_mm";

/**
 * Batch 15: the opening library's door fields: library codes, then the six requirements (Yes, No or Unknown; blank
 * is unknown) and the fire rating the opening needs. Separate from the hardware-set and exit fields above.
 */
export const LIBRARY_PARAMETER_SET_ID = "openings.opening_library";
export const LIBRARY_KEYS = {
  doorType: "openings.door_type",
  frameType: "openings.frame_type",
  hardwareSet: "openings.library_set",
  securityType: "openings.security_type",
  weatheringSet: "openings.weathering_set",
  finishSet: "openings.finish_set",
  fire: "openings.needs_fire",
  fireRating: "openings.needs_fire_rating",
  egress: "openings.needs_egress",
  accessible: "openings.needs_accessible",
  electrified: "openings.needs_electrified",
  securityDevices: "openings.needs_security_devices",
  weathering: "openings.needs_weathering",
} as const;

/** Schedules. */
export const DOOR_SCHEDULE_TEMPLATE_ID = "openings:schedule_template:door_hardware_schedule";
export const DOOR_SCHEDULE_KEY = "door_hardware_schedule";
export const HARDWARE_SET_FORM_KIND = "openings.hardware_sets";

/** The rating kind this add-on reads (the Architecture add-on registers it). */
export const FIRE_RESISTANCE_KIND = "fire_resistance";

/** Lint rules: one claim per finding. */
export const RULE_IDS = {
  ratingNotChecked: "openings.rating_not_checked",
  doorRatingMismatch: "openings.door_rating_mismatch",
  doorRatingUnreadable: "openings.door_rating_unreadable",
  /**
   * Batch 13 (P5 F1): the old rated_door_closing_latching claim, split one claim per rule, so an acceptance of "no
   * closer" can't cover "no latching" or "only the active leaf closes" on the same door. The old id is retired.
   */
  closer: "openings.rated_door_closer",
  latching: "openings.rated_door_latching",
  leafClosing: "openings.rated_door_leaf_closing",
  holdOpen: "openings.rated_door_hold_open",
  hardwareSetMissing: "openings.hardware_set_missing",
  handingMismatch: "openings.hardware_handing_mismatch",
  /**
   * Batch 14 (Dot's batch 13 check, F1): the old hardware_operation_mismatch claim, split one claim per rule, so an
   * acceptance of "no pair hardware on a pair" can't cover "pair hardware on a single leaf" after the same set is
   * edited in place. The old id is retired.
   */
  pairHardwareMissing: "openings.pair_hardware_missing",
  pairHardwareOnSingle: "openings.pair_hardware_on_single_leaf",
  exitSwingDirection: "openings.exit_swing_direction",
  exitClearWidth: "openings.exit_clear_width",
  exitNotChecked: "openings.exit_not_checked",
  egressBlocked: "openings.egress_blocked",
  egressLockOperation: "openings.egress_lock_operation",
  /** Batch 13 (P5 F1): the key, tool or special knowledge case, split from egress_lock_operation (several operations). */
  egressLockKey: "openings.egress_lock_key",
  /** Batch 10: the fail-safe case of egress_blocked, a warning until release paths are modelled. */
  egressHeldFailSafe: "openings.egress_held_fail_safe",
  /** Batch 12: an exit door's passive hardware (the latch and restraints released separately) takes more than one operation. */
  egressSingleMotion: "openings.egress_single_motion",
  /** Batch 13 (P5 F4): a door's operation doesn't read, or doesn't say how many leaves it has, so leaf checks don't run. */
  operationNotChecked: "openings.door_operation_not_checked",
  /** Idea 326: a rated door's vision lite area is over the saved limit for its wall's rating. */
  visionLiteArea: "openings.vision_lite_area",
  /** Idea 326: a rated door has a vision lite area written, but it can't be compared with a saved limit. */
  visionLiteNotChecked: "openings.vision_lite_not_checked",
  glazingType: "openings.glazing_type_mismatch",
  glazingNotChecked: "openings.glazing_not_checked",
  temperatureRise: "openings.temperature_rise_over_limit",
  temperatureNotChecked: "openings.temperature_rise_not_checked",
} as const;

/**
 * Rules that read the plan around a door rather than the door's own data (Gauntlet m24). Listed apart from
 * ALL_RULE_IDS, the door rules every made-up opening in the gate exercises.
 */
export const LAYOUT_RULE_IDS = {
  swingPlanOverlap: "openings.door_swing_plan_overlap",
  /** Idea 354: a question, not a pass or a fail. */
  lockFunctionQuestion: "openings.lock_function_question",
} as const;
export type LayoutRuleId = (typeof LAYOUT_RULE_IDS)[keyof typeof LAYOUT_RULE_IDS];
export const ALL_LAYOUT_RULE_IDS: readonly LayoutRuleId[] = Object.values(LAYOUT_RULE_IDS);

/** Batch 13: rule ids a release has retired. A model's acceptances of these no longer match any finding. */
export const RETIRED_RULE_IDS: readonly string[] = ["openings.rated_door_closing_latching", "openings.hardware_operation_mismatch"];

export type OpeningsRuleId = (typeof RULE_IDS)[keyof typeof RULE_IDS];

/**
 * Batch 15: one rule per opening-library gate, so an acceptance covers one claim. They run only on doors that use the
 * library, and are listed apart from ALL_RULE_IDS (the door rules every made-up opening exercises).
 */
export type LibraryRuleId = `openings.lib_${GateKey}`;
export const LIBRARY_RULE_IDS = Object.fromEntries(GATE_KEYS.map((k) => [k, `openings.lib_${k}`])) as { readonly [K in GateKey]: `openings.lib_${K}` };
export const ALL_LIBRARY_RULE_IDS: readonly LibraryRuleId[] = Object.values(LIBRARY_RULE_IDS);

export const ALL_RULE_IDS: readonly OpeningsRuleId[] = Object.values(RULE_IDS);
