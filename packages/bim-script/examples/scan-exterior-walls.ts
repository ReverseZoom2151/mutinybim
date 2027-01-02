/** Scan to walls, exterior: a scan from inside sees each facade's inner face only; the slab outline and a stated thickness give the outer face. */
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, pointClouds: ["showcase-scan"] },
  parameters: {
    thicknessMm: { type: "number", default: 200, min: 50, max: 1500, label: "Exterior wall thickness, mm (stated, not measured)" },
    place: { type: "boolean", label: "Place the exterior walls", default: true },
  },
  run(ctx, { thicknessMm, place }) {
    const thickness = units.mm(thicknessMm);
    const [scan] = building.scanLinks(ctx);
    if (!scan) {
      ctx.report("Exterior walls", "This host links no point cloud named showcase-scan to the model.");
      return;
    }
    const level = building.level(ctx, { name: "Level 1", elevation: units.m(0) });
    // The slab's outline the person gives: the Showcase room's inner faces, in model coordinates.
    const outline = [[-59.9, 92.1], [-54.1, 92.1], [-54.1, 95.9], [-59.9, 95.9]].map(([x, y]) => ({ x: units.m(x!), y: units.m(y!) }));
    const cut = building.scanSlice(ctx, { link: scan.link, level, at: units.m(1.2), thickness: units.mm(100) });
    // The made-up Showcase scan saw both faces of every wall. Keep the points inside the outline, and 50 mm past it,
    // to see what a scanner standing in the room sees. A real inside scan needs no such step.
    const xs = outline.map((p) => units.in_(p.x, "mm")); const ys = outline.map((p) => units.in_(p.y, "mm"));
    const inside: number[] = [];
    for (let i = 0; i + 1 < cut.xyMm.length; i += 2) {
      const x = cut.xyMm[i]!; const y = cut.xyMm[i + 1]!;
      if (x >= Math.min(...xs) - 50 && x <= Math.max(...xs) + 50 && y >= Math.min(...ys) - 50 && y <= Math.max(...ys) + 50) inside.push(x, y);
    }
    const fromInside = { ...cut, xyMm: inside, count: inside.length / 2 };
    const candidates = building.fitWalls(ctx, fromInside, { maxThickness: units.mm(400), exterior: { outline, thickness } });
    ctx.report("Wall candidates from inside the room", candidates.map((c, i) => ({
      no: i + 1, lengthMm: c.lengthMm, faces: c.faces,
      thicknessMm: c.thickness ? `${Math.round(units.in_(c.thickness, "mm"))}${c.thicknessSource === "stated" ? " (stated)" : ""}` : "one face seen",
      wall: c.exterior ? "exterior" : c.faces === 2 ? "interior" : "one face only", outlineOffsetMm: c.outlineOffsetMm ?? "", confidence: c.confidence,
    })));
    if (!place) return;
    ctx.note({ publicNote: "Exterior walls from the scan's inner faces, the slab outline and a stated thickness." });
    const exterior = candidates.filter((c) => c.exterior);
    const walls = exterior.map((c, i) => building.wall(ctx, {
      id: `scan-exterior-${i + 1}`, level, from: c.from, to: c.to, thickness: c.thickness!, height: units.m(2.7), label: "Exterior, thickness stated",
    }));
    // The whole scan has the outer faces the fit never used: a small mean and 95% say the stated thickness fits. Each
    // wall stops short of the corners (joining them is a separate step), so the other wall's end points there are its
    // largest distances.
    const deviation = building.scanDeviation(ctx, { link: scan.link, walls, tolerance: units.mm(10) });
    ctx.report("Exterior walls against the whole scan (tolerance 10 mm)", deviation.walls);
    ctx.label(`Place ${walls.length} exterior walls ${thicknessMm} mm thick (stated) on the scan's inner faces`);
  },
});
