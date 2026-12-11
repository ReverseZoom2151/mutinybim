/**
 * Finish schedule join: rows read from a specification, matched to the rooms.
 *
 * The script draws three rooms (101, 102, 103), then joins a one-page finish
 * schedule to them by room number with building.matchSchedule. The schedule
 * here is synthetic, four rows typed in as the specification prints them:
 * 101, 102 and 103 match a room, 105 names no room in the model. The report
 * reconciles the counts both ways: rows that name nothing, rooms no row
 * names, and any mark that is repeated. The join only reads; the rooms are
 * the script's only edits.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- finish-schedule-join`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const ft = units.ft;
const room = (x: number) => [
  { x: ft(x), y: ft(0) }, { x: ft(x + 14), y: ft(0) },
  { x: ft(x + 14), y: ft(12) }, { x: ft(x), y: ft(12) },
];

/** Section 09 06 00 finish schedule, as printed (synthetic). */
const FINISH_SCHEDULE = [
  { room: "101", name: "Apparatus bay", floor: "Sealed concrete", base: "None", walls: "Painted CMU" },
  { room: "102", name: "Day room", floor: "Resilient sheet", base: "Rubber", walls: "Painted gypsum board" },
  { room: "103", name: "Bunk room", floor: "Carpet tile", base: "Rubber", walls: "Painted gypsum board" },
  { room: "105", name: "Decon", floor: "Epoxy", base: "Integral cove", walls: "Epoxy paint" },
];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["room"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.room(ctx, { level, number: "101", name: "Apparatus bay", outline: room(0) });
    building.room(ctx, { level, number: "102", name: "Day room", outline: room(14) });
    building.room(ctx, { level, number: "103", name: "Bunk room", outline: room(28) });

    const join = building.matchSchedule(ctx, { rows: FINISH_SCHEDULE, key: "room", to: "room" });
    ctx.report("Finish schedule against the rooms", {
      summary: join.summary,
      matched: join.matched.map((m) => ({ row: m.row, room: m.mark, floor: FINISH_SCHEDULE[m.row - 1]?.floor })),
      unmatchedRows: join.unmatchedRows,
      unscheduled: join.unscheduled,
    });
    ctx.label(`finish schedule: ${join.matched.length} of ${join.rowCount} rows match a room, ${join.unmatchedRows.length} unmatched`);
  },
});
