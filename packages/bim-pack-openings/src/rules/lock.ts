/**
 * Idea 354: a door's lock function against the lock-function table the designer saved, for the space use on each side
 * of it (src/lock-function.ts). A mismatch is a question (info), never a pass or a fail. It reads the plan around the
 * door (the spaces beside it), so it is a layout rule.
 *
 * Not asked, so never flagged: a door with no lock function written, or one stored as something other than the five
 * functions; a model with no lock-function table, or whose table can't be used (more than one applies, it doesn't
 * read, or none applies at the current stage); a space with no use, or a use the table doesn't name.
 */
import { pinnedUse } from "@permitzip/bim-kernel";
import type { RuleDef } from "@permitzip/bim-pack/runtime";
import { doorName, doorOf } from "../door-facts";
import { LAYOUT_RULE_IDS, PACK_ID } from "../ids";
import { expectedFunctions, lockFunctionOf, lockTable, spacesBeside } from "../lock-function";
import { clip, quoted, tableName } from "../text";
import { feetOf } from "../units";
import { STAGE_PLAN_READ } from "./reads";

const lockFunctionQuestion: RuleDef = {
  id: LAYOUT_RULE_IDS.lockFunctionQuestion,
  version: 1,
  pack: PACK_ID,
  severity: "info",
  title: "Door lock function differs from what the saved lock-function table expects for a room use beside it (a question)",
  scope: "element",
  kinds: ["opening"],
  reads: ["wall", "space", "room", "element_type", "service_catalog", STAGE_PLAN_READ],
  run(ctx, el) {
    const door = doorOf(el);
    if (!door) return;
    const elements = ctx.model.elements;
    const lf = lockFunctionOf(elements, door);
    if (lf.s !== "ok") return;
    const pick = lockTable(elements);
    if (pick.s !== "ok") return;
    for (const space of spacesBeside(elements, door)) {
      const expected = expectedFunctions(pick.table, space);
      if (expected.length === 0 || expected.includes(lf.fn)) continue;
      const use = quoted(pinnedUse(space)?.name ?? "", 32);
      const which = quoted(space.number.trim() || space.name.trim() || space.id, 24);
      const message = `${doorName(ctx, door)}: lock function ${lf.fn}, but ${tableName(pick.table.name)} expects ${expected.join(" or ")} for ${use} (space ${which}). Is that intended?`;
      ctx.emit({ rule: LAYOUT_RULE_IDS.lockFunctionQuestion, severity: "info", elementIds: [door.id, space.id, pick.recordId], at: { level: ctx.levelNameOf(door), x_ft: feetOf(door.position.x), y_ft: feetOf(door.position.y), z_ft: 0 }, message: clip(message) });
    }
  },
};

export const LOCK_RULES: readonly RuleDef[] = [lockFunctionQuestion];
