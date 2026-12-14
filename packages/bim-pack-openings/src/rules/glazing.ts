/**
 * Idea 326: vision lites in rated doors. A door carries its vision lite area (the door field "Vision lite area
 * (Openings)", all leaves together, as the designer supplies it), and the rating table saved in the model may carry
 * the largest lite area a door in a wall of each rating may have (its optional `max_lite_area` column). The add-on
 * ships no limit: a table without the column sets none, and a door is never compared with a number of the add-on's own.
 *
 * Glazing requires a known positive lite area. Temperature rise also applies to solid leaves.
 */
import { elementTypeValue, type BimElement } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf, type Door } from "../door-facts";
import { EXIT_ENCLOSURE_KEY, GLAZING_TYPE_KEY, TEMPERATURE_RISE_KEY, LITE_AREA_KEY, PACK_ID, RATING_TABLE_LITE_COLUMN, RULE_IDS } from "../ids";
import { glazingCriteria, maxLiteArea } from "../rating-table";
import { fireResistanceRow, ratingState } from "../ratings";
import { clip, hoursText, quoted, tableName } from "../text";
import { feetOf } from "../units";
import { STAGE_PLAN_READ } from "./reads";

type Elements = Readonly<Record<string, BimElement>>;

export type LiteState = { readonly s: "unset" } | { readonly s: "bad"; readonly raw: string } | { readonly s: "ok"; readonly m2: number };

/** The door's vision lite area in square metres (its own value, else its type's). Blank is unset; anything else that isn't an area of 0 or more doesn't read. */
export function liteAreaOf(elements: Elements, door: BimElement): LiteState {
  const v = elementTypeValue(elements, door, LITE_AREA_KEY);
  if (v === undefined || v === null || (typeof v === "string" && v.trim() === "")) return { s: "unset" };
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? { s: "ok", m2: v } : { s: "bad", raw: typeof v === "object" ? JSON.stringify(v) : String(v) };
}

/** An area as a message shows it: up to three decimals, in m². */
const m2Text = (m2: number): string => `${Number(m2.toFixed(3))} m²`;

function emit(ctx: RuleContext, rule: string, severity: RuleDef["severity"], door: Door, ids: readonly string[], message: string): void {
  ctx.emit({ rule, severity, elementIds: ids, at: { level: ctx.levelNameOf(door), x_ft: feetOf(door.position.x), y_ft: feetOf(door.position.y), z_ft: 0 }, message: clip(message) });
}

/** The door in a rated wall with a row in the rating table, with what the lite check needs; null where the rating check can't run (rating_not_checked says why). */
function rated(ctx: RuleContext, el: BimElement) {
  const door = doorOf(el);
  if (!door) return null;
  const row = fireResistanceRow();
  const host = ctx.model.elements[door.hostId];
  if (!row || !host) return null;
  const elements = ctx.model.elements;
  const hs = ratingState(elements, host);
  if (hs.s !== "rated") return null;
  const limit = maxLiteArea(elements, hs.hours);
  if (limit.s === "no_rating") return null;
  const criteria = glazingCriteria(elements, hs.hours);
  if (!criteria) return null;
  const enclosure = elementTypeValue(elements, door, EXIT_ENCLOSURE_KEY);
  return { door, host, criteria, enclosure, limit, wallH: hoursText(row, hs.hours), lite: liteAreaOf(elements, door), name: doorName(ctx, door) };
}

const READS: RuleDef["reads"] = ["wall", "element_type", "service_catalog", STAGE_PLAN_READ];

const visionLiteArea: RuleDef = {
  id: RULE_IDS.visionLiteArea,
  version: 1,
  pack: PACK_ID,
  severity: "error",
  title: "Door vision lite area over the limit for its wall's rating (rating table saved in the model)",
  scope: "element",
  kinds: ["opening"],
  reads: READS,
  run(ctx, el) {
    const r = rated(ctx, el);
    if (!r || r.lite.s !== "ok" || !r.lite.m2) return;
    const exit = r.enclosure === "YES" ? r.criteria.criterion("exit_max_lite_area") : undefined;
    const wall = r.limit.s === "ok" ? r.limit.maxM2 : undefined;
    const max = typeof exit === "number" ? Math.min(exit, wall ?? exit) : wall;
    if (max === undefined || r.lite.m2 <= max + 1e-9) return;
    // The door, its wall and the table it was checked against, so another table gives a new id.
    const ids = [r.door.id, r.host.id, r.limit.recordId];
    emit(ctx, RULE_IDS.visionLiteArea, "error", r.door, ids, `${r.name}: vision lite area ${m2Text(r.lite.m2)} is over the ${m2Text(max)} that ${tableName(r.limit.name)} allows in wall ${r.host.id} (${r.wallH}).`);
  },
};

const visionLiteNotChecked: RuleDef = {
  id: RULE_IDS.visionLiteNotChecked,
  version: 1,
  pack: PACK_ID,
  severity: "info",
  title: "Door vision lite area can't be checked against a saved limit",
  scope: "element",
  kinds: ["opening"],
  reads: READS,
  run(ctx, el) {
    const r = rated(ctx, el);
    if (!r) return;
    const say = (ids: readonly string[], why: string) => emit(ctx, RULE_IDS.visionLiteNotChecked, "info", r.door, ids, `${r.name}: vision lite area not checked; ${why}`);
    const exit = r.criteria.criterion("exit_max_lite_area");
    const refs = [r.door.id, r.host.id, r.criteria.recordId];
    if (r.lite.s === "unset") {
      if (r.enclosure === "YES" || exit !== undefined) say(refs, "the lite area is missing.");
      return;
    }
    if (r.lite.s === "bad") return say([r.door.id], `"${quoted(r.lite.raw)}" doesn't read as an area of 0 or more.`);
    // A door with no lite has nothing to compare.
    if (r.lite.m2 === 0) return;
    if (r.enclosure === "YES" && exit == null) return say(refs, "missing or conflicting exit_max_lite_area criterion.");
    if (exit !== undefined && r.enclosure !== "YES" && r.enclosure !== "NO") return say(refs, "exit enclosure designation missing or unreadable.");
    if (r.limit.s === "no_column" && !(r.enclosure === "YES" && typeof exit === "number")) return say([r.door.id, r.host.id, r.limit.recordId], `rating table ${tableName(r.limit.name)} has no ${RATING_TABLE_LITE_COLUMN} column for the ${r.wallH} wall ${r.host.id}.`);
    if (r.limit.s === "bad") return say([r.door.id, r.host.id, r.limit.recordId], `rating table ${tableName(r.limit.name)}: ${r.limit.problem}.`);
  },
};

type Rated = NonNullable<ReturnType<typeof rated>>;

/** Check each supplied constraint independently. A missing enclosure answer never clears a known wall violation. */
function compare(r: Rated, key: string, value: string | number | undefined, unit = "") {
  const ordinary = r.criteria.criterion(key);
  const exit = r.criteria.criterion("exit_" + key);
  if (ordinary === undefined && exit === undefined && value === undefined && r.enclosure !== "YES") return {};
  const limits: (string | number)[] = [];
  let unknown: string | undefined;
  if (ordinary === null) unknown = "wall rows disagree on " + key;
  else if (ordinary !== undefined) limits.push(ordinary);
  if (r.enclosure === "YES") {
    if (exit === null) unknown = "wall rows disagree on exit_" + key;
    else if (exit === undefined) unknown = "no exit_" + key + " criterion";
    else limits.push(exit);
  } else if (exit !== undefined && r.enclosure !== "NO") {
    unknown = "exit enclosure designation missing or unreadable";
  }
  if (limits.length === 0) return { unknown: unknown ?? "no " + key + " criterion" };
  if (value === undefined) return { unknown: "door value missing or unreadable" };
  if (typeof value === "string" && new Set(limits).size > 1) return { unknown: "wall and exit glazing requirements disagree" };
  const expected = typeof value === "string" ? limits[0] : Math.min(...limits.map(Number));
  const differs = typeof value === "string" ? value !== expected : value > Number(expected) + 1e-9;
  return { unknown, mismatch: differs ? `${value}${unit}, required ${typeof value === "string" ? "" : "at most "}${expected}${unit}` : undefined };
}

function checkProperty(ctx: RuleContext, r: Rated, type: "glazing" | "rise") {
  const isGlass = type === "glazing";
  const raw = elementTypeValue(ctx.model.elements, r.door, isGlass ? GLAZING_TYPE_KEY : TEMPERATURE_RISE_KEY);
  if (isGlass && (r.lite.s === "bad" || (r.lite.s === "ok" && r.lite.m2 === 0))) return {};
  const value = isGlass
    ? typeof raw === "string" && raw.trim() && raw.trim().length <= 80 ? raw.trim() : undefined
    : typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : undefined;
  const key = isGlass ? "required_glazing_type" : "max_temperature_rise";
  const result = compare(r, key, value, isGlass ? "" : " K");
  if (isGlass && r.lite.s !== "ok" && (raw != null || r.criteria.criterion(key) !== undefined || r.criteria.criterion("exit_" + key) !== undefined)) {
    return { unknown: "lite area missing or unreadable" };
  }
  if (raw != null && value === undefined) return { unknown: "door value unreadable" };
  return result;
}

function propertyRule(type: "glazing" | "rise", id: string, unchecked: boolean): RuleDef {
  const label = type === "glazing" ? "glazing type" : "temperature rise";
  const severity = unchecked ? "info" : "error";
  return {
    id, version: 1, pack: PACK_ID, severity, title: "Door " + label + (unchecked ? " not checked" : " differs from the rating table"),
    scope: "element", kinds: ["opening"], reads: READS,
    run(ctx, el) {
      const r = rated(ctx, el);
      if (!r) return;
      const result = checkProperty(ctx, r, type);
      const reason = unchecked ? result.unknown : result.mismatch;
      if (reason) emit(ctx, id, severity, r.door, [r.door.id, r.host.id, r.criteria.recordId],
        `${r.name}: ${label}${unchecked ? " not checked" : ""}: ${reason} (${r.wallH}, ${tableName(r.criteria.name)}).`);
    },
  };
}

export const GLAZING_RULES: readonly RuleDef[] = [
  visionLiteArea, visionLiteNotChecked,
  propertyRule("glazing", RULE_IDS.glazingType, false),
  propertyRule("glazing", RULE_IDS.glazingNotChecked, true),
  propertyRule("rise", RULE_IDS.temperatureRise, false),
  propertyRule("rise", RULE_IDS.temperatureNotChecked, true),
];
