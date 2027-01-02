/** Scan to walls from a text point cloud: fit walls to a linked XYZ file in stated millimetres, and check the LAS file of the same room agrees. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  // The host checks each linked file against its digest and sends a bounded sample with the run: the script opens no file.
  reads: { levels: true, pointClouds: ["showcase-scan-xyz", "showcase-scan"] },
  parameters: { place: { type: "boolean", label: "Place the walls both faces were seen for", default: true } },
  run(ctx, { place }) {
    const scans = building.scanLinks(ctx);
    const text = scans.find((s) => s.format !== "las");
    if (!text) {
      ctx.report("Scan to walls from text", "This host links no text point cloud named showcase-scan-xyz to the model.");
      return;
    }
    // A text file says nothing about its unit: the unit and placement are what the person stated when linking it.
    ctx.report("Linked scans", scans.map((s) => ({
      link: s.link, format: s.format, version: s.version, units: s.units, synthetic: s.synthetic,
      points: s.pointCount, sample: s.samplePoints, spacingMm: units.in_(s.sampleSpacing, "mm"),
    })));
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    const fit = (link: string) => building.fitWalls(ctx, building.scanSlice(ctx, { link, level, at: units.m(1.2), thickness: units.mm(100) }), { minLength: units.m(0.6), maxThickness: units.mm(400) });
    const candidates = fit(text.link);
    const las = scans.find((s) => s.format === "las");
    ctx.report("Wall candidates at 1.2 m", {
      fromText: candidates.length,
      fromLas: las ? fit(las.link).length : "no LAS link for this room",
      walls: candidates.map((c, i) => ({ no: i + 1, lengthMm: c.lengthMm, thicknessMm: c.thickness ? Math.round(units.in_(c.thickness, "mm")) : "one face seen", confidence: c.confidence })),
    });
    if (!place) return;
    ctx.note({ publicNote: "Walls fitted to the linked XYZ scan, placed where the scan saw both faces." });
    const accepted = candidates.filter((c) => c.thickness !== null && c.confidence >= 0.5);
    const walls = accepted.map((c, i) => building.wall(ctx, {
      id: `scan-text-wall-${i + 1}`, level, from: c.from, to: c.to, thickness: c.thickness!, height: units.m(2.7), label: "Fitted to the XYZ scan",
    }));
    const deviation = building.scanDeviation(ctx, { link: text.link, walls, tolerance: units.mm(10) });
    ctx.label(`Place ${walls.length} walls fitted to the linked XYZ scan; ${deviation.beyond} beyond 10 mm`);
  },
});
