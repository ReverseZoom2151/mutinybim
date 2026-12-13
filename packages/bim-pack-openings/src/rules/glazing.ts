/**
 * Idea 326: vision lites in rated doors. A door carries its vision lite area (the door field "Vision lite area
 * (Openings)", all leaves together, as the designer supplies it), and the rating table saved in the model may carry
 * the largest lite area a door in a wall of each rating may have (its optional `max_lite_area` column). The add-on
 * ships no limit: a table without the column sets none, and a door is never compared with a number of the add-on's own.
 *
 * Checked only where a lite area is written. A blank lite area is not known, never "no lite"; such a door is left
 * unchecked, not passed (write 0 for a door with no lite). Glazing type, wired glass and temperature rise are not
 * checked.
 */
import { elementTypeValue, type BimElement } from "@permitzip/bim-kernel";
import type { RuleContext, RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf, type Door } from "../door-facts";
import { LITE_AREA_KEY, PACK_ID, RATING_TABLE_LITE_COLUMN, RULE_IDS } from "../ids";
import { maxLiteArea } from "../rating-table";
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
  return { door, host, limit, wallH: hoursText(row, hs.hours), lite: liteAreaOf(elements, door), name: doorName(ctx, door) };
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
    if (!r || r.limit.s !== "ok" || r.lite.s !== "ok") return;
    if (r.lite.m2 <= r.limit.maxM2 + 1e-9) return;
    // The door, its wall and the table it was checked against, so another table gives a new id.
    const ids = [r.door.id, r.host.id, r.limit.recordId];
    emit(ctx, RULE_IDS.visionLiteArea, "error", r.door, ids, `${r.name}: vision lite area ${m2Text(r.lite.m2)} is over the ${m2Text(r.limit.maxM2)} that ${tableName(r.limit.name)} allows in wall ${r.host.id} (${r.wallH}).`);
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
    if (!r || r.lite.s === "unset") return;
    const say = (ids: readonly string[], why: string) => emit(ctx, RULE_IDS.visionLiteNotChecked, "info", r.door, ids, `${r.name}: vision lite area not checked; ${why}`);
    if (r.lite.s === "bad") return say([r.door.id], `"${quoted(r.lite.raw)}" doesn't read as an area of 0 or more.`);
    // A door with no lite has nothing to compare.
    if (r.lite.m2 === 0) return;
    if (r.limit.s === "no_column") return say([r.door.id, r.host.id, r.limit.recordId], `rating table ${tableName(r.limit.name)} has no ${RATING_TABLE_LITE_COLUMN} column for the ${r.wallH} wall ${r.host.id}.`);
    if (r.limit.s === "bad") return say([r.door.id, r.host.id, r.limit.recordId], `rating table ${tableName(r.limit.name)}: ${r.limit.problem}.`);
  },
};

export const GLAZING_RULES: readonly RuleDef[] = [visionLiteArea, visionLiteNotChecked];
