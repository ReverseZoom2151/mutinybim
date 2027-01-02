// SPDX-License-Identifier: Apache-2.0
/**
 * A scatter chart whose point size comes from a column: each room along its
 * area, one row per use, the point sized by the people in it.
 *
 * `fields.size` takes a number column. The chart prints a size legend under
 * the plot, keeps every point between a smallest and a largest radius, and
 * grows a point's area in step with its value. Size is the only thing that
 * changes, never ink, so a black and white print reads the same. A room with
 * no count, or a negative one, is left off and counted in the note under the
 * chart. The rooms here are made up.
 *
 * Run it: `npm run example -- point-size-chart`.
 */
import { building, charts, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const ROOMS = [
  { number: "PS-101", name: "LOBBY", use: "main_entry_lobby", width: 40, people: 12 },
  { number: "PS-102", name: "SHOP", use: "retail_sales", width: 30, people: 24 },
  { number: "PS-103", name: "OPEN OFFICE", use: "office_space", width: 60, people: 30 },
  { number: "PS-104", name: "PRIVATE OFFICE", use: "office_space", width: 14, people: 2 },
  { number: "PS-105", name: "CONFERENCE", use: "conference_meeting", width: 20, people: 14 },
] as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["view", "sheet", "viewport", "space", "room"] },
  notes: { publicNote: "Added a scatter chart of room area by use, each point sized by the people in the room." },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels().find((l) => l.kind === "level")?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    let x = 0;
    for (const room of ROOMS) {
      const outline = [[x, 0], [x + room.width, 0], [x + room.width, 25], [x, 25]].map(([px = 0, py = 0]) => ({ x: ft(px), y: ft(py) }));
      building.space(ctx, { level, number: room.number, name: room.name, use: room.use, occupants: room.people, outline });
      x += room.width + 1;
    }
    const rooms = documents.schedule(ctx, { id: "sched-sized-rooms", name: "Rooms and their people", classes: ["gen.space"], columns: ["number", "name", "space_use", "area", "occupants"], sort: ["number"] });

    // x is the room's area, y its use, and the point's size the people in it.
    const chart = charts.create(ctx, {
      name: "Example rooms by area, sized by people",
      data: charts.schedule(rooms),
      layers: [{ mark: "scatter", fields: { x: "area", y: "space_use", size: "occupants", label: "name" } }],
      x: { label: "Room area", unit: "ft2" },
      y: { label: "Use" },
    });

    const sheet = documents.sheet(ctx, { number: "G-102", name: "Point size chart" });
    documents.place(ctx, sheet, chart, { x: units.mm(180), y: units.mm(200) });

    const drawn = charts.values(ctx, chart);
    ctx.report("What the point sizes mean", drawn.size ?? "No point is sized.");
    ctx.report("Each room as it prints", drawn.series.flatMap((s) => s.points.flatMap((p) => (p ? [{ room: p.label, areaSqFt: Math.round(p.x), people: p.size }] : []))));
    ctx.report("Notes under the chart", drawn.notes);
    ctx.label("Point size chart on G-102");
  },
});
