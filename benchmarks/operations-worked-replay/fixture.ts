// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, units } from "@permitzip/bim-script";

const point = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: { library: { type: "boolean", label: "Build the fictional library reading room", default: false } },
  run(ctx, { library }) {
    ctx.label("Build a fictional operations replay fixture");
    const level = building.level(ctx, { name: "Synthetic ground floor", elevation: units.mm(0) });
    const length = library ? 9000 : 11_000;
    const width = library ? 7200 : 7800;
    const walls = building.walls(ctx, { level, closed: true,
      points: [point(0, 0), point(length, 0), point(length, width), point(0, width)],
      height: units.mm(library ? 3100 : 4100), thickness: units.mm(180) });
    building.door(ctx, { id: "fixture-opening", wall: walls.element(1), along: units.mm(library ? 3500 : 4800),
      width: units.mm(library ? 1400 : 3200), height: units.mm(library ? 2100 : 2700),
      operation: library ? "SINGLE_SWING_LEFT" : "ROLLINGUP", external: true, mark: library ? "READING-ENTRY" : "EXERCISE-BAY" });
    building.spaceInWalls(ctx, { id: "fixture-space", level, inside: point(length / 2, width / 2),
      number: "01", name: library ? "Synthetic library reading room" : "Synthetic apparatus bay",
      ...(library ? { occupants: 18 } : {}) });
    building.setSiteLocation(ctx, {
      location: { latitudeDeg: 43.01, longitudeDeg: -79.02, elevation: units.m(120), timeZoneOffsetHours: -5, label: "Fictional reference location" },
      designConditions: [
        { id: "fictional-winter", label: "Authored fictional winter", season: "winter", dryBulb: -14, month: 1, day: 18 },
        { id: "fictional-summer", label: "Authored fictional summer", season: "summer", dryBulb: 29, wetBulb: 20,
          dailyRange: 9, month: 7, day: 16 },
      ],
    });
    documents.planView(ctx, { level, name: "Synthetic replay plan", scale: 50 });
  },
});
