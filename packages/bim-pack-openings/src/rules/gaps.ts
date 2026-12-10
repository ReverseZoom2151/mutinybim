/**
 * Mike's idea #325: a fire-rated door's gaps. The first step: a door whose own fire rating reads, and that stores no
 * bottom undercut (or one that doesn't read), says its undercut isn't checked. It never passes a door: with an
 * undercut stored, this rule says nothing, since no limit is checked yet.
 *
 * Like hardware_set_missing, which waits until the model has a saved set, it runs once any door in the model stores an
 * undercut, so a model that hasn't taken up the field doesn't get a new finding on every rated door.
 */
import { elementsOfKind, type BimElement } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf } from "../door-facts";
import { undercutOf } from "../gaps";
import { GAP_RULE_IDS, PACK_ID, UNDERCUT_KEY } from "../ids";
import { fireResistanceRow, ratingState } from "../ratings";
import { clip, hoursText, quoted } from "../text";
import { feetOf } from "../units";

type Elements = Readonly<Record<string, BimElement>>;

/** Whether any door stores an undercut, per model state; the kind index reads openings only, never every element. */
const anyCache = new WeakMap<Elements, boolean>();
function anyUndercut(elements: Elements): boolean {
  const known = anyCache.get(elements);
  if (known !== undefined) return known;
  const any = elementsOfKind(elements, "opening").some((el) => {
    const v = el.values?.[UNDERCUT_KEY];
    return v !== undefined && v !== null && v !== "";
  });
  anyCache.set(elements, any);
  return any;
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
  available: (ctx) => (anyUndercut(ctx.model.elements) ? null : "No door in this model stores a bottom undercut yet"),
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
