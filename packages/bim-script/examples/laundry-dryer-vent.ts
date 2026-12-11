/**
 * Laundry dryer vent: a house laundry with a dryer whose vent run reports
 * its length and elbows.
 *
 * The script draws a 8 x 6 ft laundry with an 8 ft ceiling, builds a dryer
 * part type with a 4 in. round vent outlet on its top, places it by the
 * back wall, and routes the vent up through the ceiling and across the
 * attic to a termination at the outside wall. Then it reports the run's
 * length and its elbows, worked out from the route's own points.
 *
 * Every size here is made up for the example. It checks no code limit on
 * dryer vent length: it only measures the run, so a person can compare it
 * with the dryer maker's and the local code's limits.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- laundry-dryer-vent`.
 */
import { defineScript, units, routes, parts, building, equipment } from "@permitzip/bim-script";

const ft = units.ft;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

/** The vent's path after it leaves the dryer, in feet: [x, y, height]. */
const VENT_PATH: readonly (readonly [number, number, number])[] = [
  [3, 1.5, 9], // straight up from the outlet, through the 8 ft ceiling
  [3, 4, 9], // across the attic, over the laundry
  [0, 4, 9], // to the outside wall
];
/** Where the dryer stands, and its vent outlet: on its top, 38 in. up. */
const OUTLET: readonly [number, number, number] = [3, 1.5, 38 / 12];

/** Length of a run through points, and how many times it turns (one elbow per turn). */
function measureVent(points: readonly (readonly [number, number, number])[]): { lengthFt: number; elbows: number } {
  let lengthFt = 0;
  let elbows = 0;
  let last: readonly number[] | null = null;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len = Math.hypot(d[0]!, d[1]!, d[2]!);
    if (len === 0) continue;
    lengthFt += len;
    const dir = d.map((v) => v / len);
    if (last && Math.abs(dir[0]! * last[0]! + dir[1]! * last[1]! + dir[2]! * last[2]! - 1) > 1e-9) elbows += 1;
    last = dir;
  }
  return { lengthFt: Math.round(lengthFt * 100) / 100, elbows };
}

export default defineScript({
  kind: "route",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    // The laundry: 8 ft x 6 ft, walls up to the roof framing, an 8 ft ceiling.
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.walls(ctx, { level, points: [at(0, 0), at(8, 0), at(8, 6), at(0, 6)], closed: true, thickness: inch(6), height: ft(10) });
    building.spaceInWalls(ctx, { level, inside: at(4, 3), number: "105", name: "Laundry" });

    // The dryer's part type: a 27 in. box with a 4 in. round vent outlet on its top.
    const dryer = parts.part("Clothes dryer", { type: "27 in., vented", category: "mechanical_equipment" });
    dryer.box({ length: inch(27), width: inch(28), height: inch(38) });
    dryer.connector("top", { id: "vent", label: "Vent outlet", domain: "duct", systemKind: "exhaust_air", shape: "round", diameter: inch(4) });
    ctx.edit({ type: "save_part_types", label: "Clothes dryer, 27 in.", types: [{ typeId: "example.dryer.27", definition: dryer.build() }] });

    // By the back wall, on the floor.
    const unit = equipment.place(ctx, { level, type: "example.dryer.27", at: at(OUTLET[0], OUTLET[1]), height: ft(0), mark: "D-1" });

    // The vent: 4 in. round, up through the ceiling, across and out the wall.
    routes.along(ctx, {
      level,
      domain: "duct",
      size: routes.round(inch(4)),
      system: { id: "dv-1", kind: "exhaust_air", name: "Dryer vent" },
      from: unit.connector("vent"),
      points: VENT_PATH.map(([x, y, h]) => ({ x: ft(x), y: ft(y), height: ft(h) })),
    });

    const vent = measureVent([OUTLET, ...VENT_PATH]);
    ctx.report("Dryer vent D-1", { lengthFt: vent.lengthFt, elbows: vent.elbows, size: "4 in. round", termination: "outside wall" });
    ctx.label(`Dryer vent: ${vent.lengthFt} ft with ${vent.elbows} elbows, 4 in. round, to the outside wall`);
  },
});
