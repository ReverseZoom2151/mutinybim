// SPDX-License-Identifier: Apache-2.0
import { elementTypeSize, fineLengthText, unitSystemOf } from "@permitzip/bim-kernel";
import { clip, feet } from "../format";
import type { RuleDef } from "../registry";

const WALL_THICKNESS = "wall-thickness-differs-from-type";

/**
 * A typed wall whose own thickness is not its type's (idea 283). Picking a
 * type sets the wall to the type's thickness, but a wall drawn with its own
 * size, or a type whose thickness changed afterwards, can leave the two
 * apart, and the IFC export then writes the type beside a body of another
 * thickness. Report only: the wall, its type and the difference.
 */
export const typeSizeRules: readonly RuleDef[] = [{
  id: WALL_THICKNESS, title: "A wall's thickness differs from its type's", version: 1,
  pack: "coordination", severity: "warning", scope: "element", kinds: ["wall"], reads: ["element_type"],
  run(ctx, wall) {
    if (wall.kind !== "wall" || wall.typeId === undefined) return;
    const type = ctx.model.elements[wall.typeId];
    const typeMm = elementTypeSize(type?.kind === "element_type" ? type : null)?.thicknessMm;
    if (typeMm === undefined) return;
    const deltaMm = wall.thickness - typeMm;
    if (Math.abs(deltaMm) <= ctx.config.tolerance_in * 25.4 + 1e-6) return;
    const units = unitSystemOf(ctx.model);
    const typeName = type?.kind === "element_type" ? type.name : wall.wallType;
    const mid = { x: (wall.start.x + wall.end.x) / 2, y: (wall.start.y + wall.end.y) / 2 };
    ctx.emit({
      rule: WALL_THICKNESS, severity: "warning", elementIds: [wall.id, wall.typeId],
      message: clip(
        `${ctx.name(wall.id)} is ${fineLengthText(wall.thickness, units)} thick, but its type ${typeName} is ${fineLengthText(typeMm, units)} ` +
        `(${fineLengthText(Math.abs(deltaMm), units)} ${deltaMm < 0 ? "thinner" : "thicker"}). Change the wall's thickness or give it the type that matches`,
      ),
      at: { level: ctx.levelNameOf(wall), x_ft: feet(mid.x, 5), y_ft: feet(mid.y, 5), z_ft: 0 },
    });
  },
}];
