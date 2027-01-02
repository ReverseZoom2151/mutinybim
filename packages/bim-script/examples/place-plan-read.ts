// SPDX-License-Identifier: Apache-2.0
/**
 * Place a plan read as walls with their doors and windows, and list what was left out and why.
 *
 * A synthetic 6 x 4 m room drawn in millimetres is linked to Level 1 as a DXF: four walls drawn with both faces, a
 * swing door in the south wall, a glazed window in the north wall, and a partition drawn as one line across the
 * middle. documents.readPlan reads it inside a window checked on three grid points, and building.placePlanRead places
 * it: the four paired walls, the door at its station with its hinge and swing side, and the window. The one-line
 * partition reads as single_face, with an assumed thickness, so it is skipped with the reason. Pass accept to place it.
 *
 * Nothing changes until the person approves the preview. Run it: paste it to an assistant connected to the MutinyBIM
 * tool server ("run this script"), or `npm run example -- place-plan-read`.
 */
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Clear of the building in the Showcase demo and of the other plan-read examples.
const BASE = { x: units.in_(units.ft(760), "mm"), y: units.in_(units.ft(460), "mm") };

const seg = (x1: number, y1: number, x2: number, y2: number, layer: string) => ({ x1, y1, x2, y2, layer });
/** A quarter swing arc drawn as short lines, the way a DXF flattens it. */
const arc = (cx: number, cy: number, r: number, layer: string) =>
  Array.from({ length: 8 }, (_, i) => {
    const a = (i * Math.PI) / 16;
    const b = ((i + 1) * Math.PI) / 16;
    return seg(cx + r * Math.cos(a), cy + r * Math.sin(a), cx + r * Math.cos(b), cy + r * Math.sin(b), layer);
  });

const LINES = [
  // South wall, 200 mm, broken 1000 to 1900 for a door: hinge at 1000, leaf drawn open into the room.
  seg(-100, -100, 1000, -100, "A-WALL"), seg(1900, -100, 6100, -100, "A-WALL"),
  seg(100, 100, 1000, 100, "A-WALL"), seg(1900, 100, 5900, 100, "A-WALL"),
  seg(1000, -100, 1000, 100, "A-WALL"), seg(1900, -100, 1900, 100, "A-WALL"),
  ...arc(1000, 100, 900, "A-DOOR"), seg(1000, 100, 1000, 1000, "A-DOOR"),
  // North wall, broken 2200 to 3800 for a window with two glazing lines.
  seg(-100, 4100, 2200, 4100, "A-WALL"), seg(3800, 4100, 6100, 4100, "A-WALL"),
  seg(100, 3900, 2200, 3900, "A-WALL"), seg(3800, 3900, 5900, 3900, "A-WALL"),
  seg(2200, 3900, 2200, 4100, "A-GLAZ"), seg(3800, 3900, 3800, 4100, "A-GLAZ"),
  seg(2200, 3985, 3800, 3985, "A-GLAZ"), seg(2200, 4015, 3800, 4015, "A-GLAZ"),
  // East and west walls.
  seg(6100, -100, 6100, 4100, "A-WALL"), seg(5900, 100, 5900, 3900, "A-WALL"),
  seg(-100, -100, -100, 4100, "A-WALL"), seg(100, 100, 100, 3900, "A-WALL"),
  // A partition drawn as one line, meeting the south and north walls.
  seg(3000, 100, 3000, 3900, "A-WALL"),
];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["drawing_underlay", "wall", "opening"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Read a synthetic DXF room and place its walls, door and window with building.placePlanRead." });
    const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const id = documents.linkCad(ctx, {
      name: "Room (synthetic).dxf", format: "dxf", cadUnit: "mm", host: { kind: "level", level },
      modelAt: { x: units.mm(BASE.x), y: units.mm(BASE.y) },
      vectors: { layers: [{ name: "A-WALL" }, { name: "A-DOOR" }, { name: "A-GLAZ" }], segments: LINES },
    });
    // Three grid points, in drawing mm and model mm. The third, off the first two's line, checks them.
    const grid = (x: number, y: number) => ({ sheet: { x, y }, modelMm: { x: BASE.x + x, y: BASE.y + y } });
    const plan = documents.readPlan(ctx, id, {
      crop: { minX: -300, minY: -300, maxX: 6300, maxY: 4300 },
      controls: [grid(0, 0), grid(6000, 0), grid(0, 4000)],
      toleranceMm: 2,
      layers: ["A-WALL"],
    });

    // Paired and gap-closed walls only (the default). The door and window go on the walls the read found them in.
    const placed = building.placePlanRead(ctx, plan, { height: units.mm(3000), doorHeight: units.mm(2100), windowSill: units.mm(900), windowHeight: units.mm(1500) });

    ctx.report("Placed from the plan read", {
      level: placed.level,
      walls: placed.walls.map((w) => `${w.readId} (${w.confidence}) -> ${w.id}`),
      doors: placed.doors.map((d) => `${d.readId} -> ${d.id} on ${d.wall}`),
      windows: placed.windows.map((w) => `${w.readId} -> ${w.id} on ${w.wall}`),
      skipped: placed.skipped.map((s) => `${s.kind} ${s.readId}: ${s.reason}`),
      notes: plan.notes.map((n) => n.reason),
    });
    ctx.label("Walls, a door and a window placed from a plan read");
  },
});
