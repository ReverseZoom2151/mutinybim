// SPDX-License-Identifier: Apache-2.0
/** Scan to walls, joined: fit walls to a linked point cloud, join them at their corners and across a door, and place them. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // The host checks the linked file against its digest and sends a bounded sample with the run: the script opens no file.
  reads: { levels: true, pointClouds: ["showcase-scan"] },
  parameters: { place: { type: "boolean", label: "Place the joined walls both faces were seen for", default: true } },
  run(ctx, { place }) {
    const [scan] = building.scanLinks(ctx);
    if (!scan) {
      ctx.report("Join wall candidates", "This host links no point cloud named showcase-scan to the model.");
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const cut = building.scanSlice(ctx, { link: scan.link, level, at: units.m(1.2), thickness: units.mm(100) });
    const candidates = building.fitWalls(ctx, cut, { minLength: units.m(0.6), maxThickness: units.mm(400) });
    // The partition's door splits it in two: a 1 m gap lets its halves merge. The corners are a few mm apart, and the
    // partition stops about 100 mm short of the outer walls: snapping moves those ends onto the axes they meet.
    const joined = building.joinWallCandidates(ctx, candidates, { gap: units.m(1) });
    ctx.report("Joined walls", joined.walls.map((w, i) => ({
      no: i + 1, from: [units.in_(w.from.x, "mm"), units.in_(w.from.y, "mm")], to: [units.in_(w.to.x, "mm"), units.in_(w.to.y, "mm")],
      lengthMm: w.lengthMm, thicknessMm: w.thickness ? Math.round(units.in_(w.thickness, "mm")) : "one face seen",
      fromCandidates: w.sources.map((s) => s + 1),
    })));
    ctx.report("Merged", joined.merged);
    ctx.report("Moved ends", joined.moved);
    ctx.report("Junctions", joined.junctions);
    ctx.report("Open ends", joined.open.length ? joined.open : "None: every end meets another wall.");
    if (!place) return;
    ctx.note({ publicNote: "Walls fitted to the linked scan and joined at their corners, placed where the scan saw both faces." });
    // A one-face wall needs the person's thickness and side, so only two-face walls are placed.
    const walls = joined.walls.filter((w) => w.thickness !== null).map((w, i) => building.wall(ctx, {
      id: `scan-joined-wall-${i + 1}`, level, from: w.from, to: w.to, thickness: w.thickness!, height: units.m(2.7), label: "Fitted to the scan and joined",
    }));
    const deviation = building.scanDeviation(ctx, { link: scan.link, walls, tolerance: units.mm(10) });
    ctx.report("Deviation from the scan (tolerance 10 mm)", deviation.walls);
    ctx.label(`Place ${walls.length} joined walls: ${joined.merged.length} merged, ${joined.moved.length} ends moved, ${joined.junctions.length} junctions, ${joined.open.length} open ends`);
  },
});
