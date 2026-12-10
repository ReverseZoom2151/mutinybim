/**
 * Mike's idea #325: a fire-rated door's gaps. The first step: a door whose own fire rating reads, and that stores no
 * bottom undercut (or one that doesn't read), says its undercut isn't checked. It never passes a door: with an
 * undercut stored, this rule says nothing, since no limit is checked yet.
 *
 * Measured undercuts do not produce a compliance verdict; this lint only reports
 * missing or unreadable bottom measurements after the model starts recording
 * them. An explicit script review still returns not_checked before that.
 */
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf } from "../door-facts";
import { undercutOf } from "../gaps";
import { GAP_RULE_IDS, PACK_ID } from "../ids";
import { fireResistanceRow, ratingState } from "../ratings";
import { clip, hoursText, quoted } from "../text";
import { feetOf } from "../units";

type Elements = Readonly<Record<string, BimElement>>;
const anyCache = new WeakMap<Elements, boolean>();

function recordsUndercuts(elements: Elements): boolean {
  const cached = anyCache.get(elements);
  if (cached !== undefined) return cached;
  const recorded = elementsOfKind(elements, "opening").some((el) => !!doorOf(el) && undercutOf(el).s !== "unset");
  anyCache.set(elements, recorded);
  return recorded;
}

const undercutNotChecked: RuleDef = {
  id: GAP_RULE_IDS.undercutNotChecked,
  version: 1,
  pack: PACK_ID,
  severity: "info",
  title: "Fire-rated door's bottom undercut isn't stored, so it isn't checked",
  scope: "element",
  kinds: ["opening"],
  reads: ["element_type"],
  available: (ctx) => recordsUndercuts(ctx.model.elements) ? null : "Bottom undercuts are not checked because no door in this model records one.",
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const row = fireResistanceRow();
    if (!row) return;
    const rating = ratingState(ctx.model.elements, door);
    if (rating.s !== "rated") return;
    const u = undercutOf(door);
    if (u.s === "ok") return;
    const why = u.s === "unset" ? "it stores none; fill Bottom undercut (Openings)" : `"${quoted(u.raw, 24)}" doesn't read as a length; enter one of 0 or more`;
    ctx.emit({
      rule: GAP_RULE_IDS.undercutNotChecked,
      severity: "info",
      elementIds: [door.id],
      at: { level: ctx.levelNameOf(door), x_ft: feetOf(door.position.x), y_ft: feetOf(door.position.y), z_ft: 0 },
      message: clip(`${doorName(ctx, door)}: bottom undercut not checked on a ${hoursText(row, rating.hours)} rated door; ${why}.`),
    });
  },
};

export const GAP_RULES: readonly RuleDef[] = [undercutNotChecked];
