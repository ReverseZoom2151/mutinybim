/**
 * The outside-the-building check judges a part against the whole building.
 * A part that belongs outside the walls (a fire department connection) says
 * so with `location: exterior` on its type, and the check leaves it alone;
 * the same part without that value is flagged. A part high in a
 * double-height room, with a floor under it on a lower level, is inside.
 * Run on an empty model, or set `showcase` to true to check the Showcase's
 * fire department connection (fdc-1) on its east face.
 */
import { building, checks, defineScript, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { showcase: { type: "boolean", label: "Check the Showcase fire department connection", default: false } },
  run(ctx, { showcase }) {
    const ids: string[] = [];
    if (showcase) {
      ids.push("fdc-1");
    } else {
      const ft = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
      const l1 = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const l2 = building.level(ctx, { name: "Level 2", elevation: units.ft(14) });
      building.floor(ctx, { level: l1, points: [ft(0, 0), ft(40, 0), ft(40, 30), ft(0, 30)], thickness: units.in(6) });
      // Level 2 covers the west half only: the east half is a double-height hall.
      building.floor(ctx, { level: l2, points: [ft(0, 0), ft(20, 0), ft(20, 30), ft(0, 30)], thickness: units.in(6) });
      const connection = (exterior: boolean) => {
        const b = parts.part("Fire department connection", { type: exterior ? "Exterior" : "Unmarked", category: "pipe_accessory" });
        if (exterior) b.param("location", { label: "Location", value: "exterior" });
        b.box({ length: units.in(5), width: units.in(14), height: units.in(8) });
        return b.build();
      };
      ctx.edit({ type: "save_part_types", types: [
        { typeId: "example.fdc.exterior", definition: connection(true) },
        { typeId: "example.fdc.unmarked", definition: connection(false) },
      ] });
      ids.push(
        equipment.place(ctx, { level: l1, type: "example.fdc.exterior", at: ft(42, 10), height: units.ft(2.5), mark: "FDC-EXT" }).id,
        equipment.place(ctx, { level: l1, type: "example.fdc.unmarked", at: ft(42, 20), height: units.ft(2.5), mark: "FDC-PLAIN" }).id,
        // In the double-height hall, 10 ft above Level 2 with no Level 2 floor under it: inside the building.
        equipment.place(ctx, { level: l2, type: "example.fdc.unmarked", at: ft(30, 15), height: units.ft(10), mark: "HIGH-1" }).id,
      );
      ctx.note({ publicNote: "Demonstrate which parts the outside-the-building check flags." });
    }
    const outside = checks.clashes(ctx, { ids, types: ["placement"], ruleset: "issue" })
      .filter((f) => f.rule === "outside-building" && f.elementIds.some((id) => ids.includes(id)))
      .map((f) => f.message);
    ctx.label(showcase ? "Check the Showcase fire department connection against the building" : "Place two connections outside and a part high in a hall, and check them");
    ctx.report("Outside the building", { checked: ids.length, outside });
  },
});
