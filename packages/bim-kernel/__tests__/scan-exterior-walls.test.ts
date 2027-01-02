/**
 * @jest-environment node
 *
 * #5279 slice 7: exterior walls from a slab outline. A scan from inside sees each facade's inner face only; the slab
 * outline offset outward by a stated thickness gives each such face its partner, so it becomes a two-face exterior wall.
 * Synthetic clouds only, written and read back as LAS like a linked scan.
 */
import { exteriorWallFits, exteriorWallsProblem, fitWallCandidates, readScanCloud, scanCut, swellOutline, writeLas12, type ScanLink, type WallFit } from "../src";

const LINK: ScanLink = { id: "scan", label: "Test scan", digest: `sha384:${"0".repeat(96)}`, format: "las", units: "m", basis: { kind: "file_origin" } };

/** A seeded generator, so every cloud here is the same each run. */
function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (sigma: number) => sigma * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

type P3 = [number, number, number];

/** Points (m) on a vertical face along a line, every 50 mm and every 150 mm up to 2.55 m, with 2 mm noise. */
function face(noise: (s: number) => number, x0: number, y0: number, x1: number, y1: number, out: P3[]) {
  const len = Math.hypot(x1 - x0, y1 - y0);
  for (let z = 0.15; z < 2.6; z += 0.15) {
    for (let s = 0; s <= len + 1e-9; s += 0.05) {
      const f = s / len;
      out.push([x0 + (x1 - x0) * f + noise(0.002), y0 + (y1 - y0) * f + noise(0.002), z + noise(0.002)]);
    }
  }
}

/** The fit at 1.2 m over a cloud of `points` (m). */
function fitOf(points: P3[]): WallFit[] {
  return fitWallCandidates(scanCut(readScanCloud(writeLas12(points), LINK).points, 1200, 100));
}

/**
 * A 6 m by 4 m room scanned from inside: the four facades' inner faces only, and a 100 mm partition at x = 3.5 m seen
 * on both sides.
 */
function roomFromInside(): P3[] {
  const noise = seeded(5279);
  const out: P3[] = [];
  face(noise, 0, 0, 6, 0, out);
  face(noise, 6, 0, 6, 4, out);
  face(noise, 6, 4, 0, 4, out);
  face(noise, 0, 4, 0, 0, out);
  face(noise, 3.45, 0.2, 3.45, 3.8, out);
  face(noise, 3.55, 0.2, 3.55, 3.8, out);
  return out;
}

/** The room's slab outline, mm, anticlockwise. */
const ROOM = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];

const exterior = (fits: readonly WallFit[]) => fits.filter((f) => "exterior" in f);

describe("exterior walls from a slab outline", () => {
  const fits = fitOf(roomFromInside());

  it("starts from four one-face facades and a two-face partition", () => {
    expect(fits.filter((f) => f.faces === 1)).toHaveLength(4);
    expect(fits.filter((f) => f.faces === 2)).toHaveLength(1);
  });

  it("turns each one-face facade into a two-face wall of the stated thickness, outside the seen face", () => {
    const walls = exteriorWallFits(fits, { outline: ROOM, thicknessMm: 300 });
    const ext = exterior(walls);
    expect(ext).toHaveLength(4);
    for (const w of ext) {
      expect(w).toMatchObject({ faces: 2, thicknessMm: 300, exterior: true, thicknessSource: "stated" });
    }
    // Each centre line sits 150 mm outside the outline edge the face was seen on.
    const south = ext.find((w) => Math.abs(w.start.y - w.end.y) < 5 && w.start.y < 2000)!;
    const east = ext.find((w) => Math.abs(w.start.x - w.end.x) < 5 && w.start.x > 3000)!;
    const north = ext.find((w) => Math.abs(w.start.y - w.end.y) < 5 && w.start.y > 2000)!;
    const west = ext.find((w) => Math.abs(w.start.x - w.end.x) < 5 && w.start.x < 3000)!;
    expect((south.start.y + south.end.y) / 2).toBeCloseTo(-150, -1);
    expect((east.start.x + east.end.x) / 2).toBeCloseTo(6150, -1);
    expect((north.start.y + north.end.y) / 2).toBeCloseTo(4150, -1);
    expect((west.start.x + west.end.x) / 2).toBeCloseTo(-150, -1);
    expect([south, east, north, west].map((w) => (w as unknown as { outlineEdge: number }).outlineEdge)).toEqual([0, 1, 2, 3]);
    // The seen face lies on the outline within the scan's noise.
    for (const w of ext) expect(Math.abs((w as unknown as { outlineOffsetMm: number }).outlineOffsetMm)).toBeLessThan(5);
    // Length, residual, points and confidence stay the seen face's: the outer face is stated, not seen.
    const before = fits.filter((f) => f.faces === 1);
    expect(ext.map((w) => [w.lengthMm, w.residualMm, w.pointCount, w.confidence]).sort()).toEqual(before.map((f) => [f.lengthMm, f.residualMm, f.pointCount, f.confidence]).sort());
  });

  it("gives the same walls whichever way the outline winds, closed or not", () => {
    const a = exteriorWallFits(fits, { outline: ROOM, thicknessMm: 300 });
    const clockwise = [...ROOM].reverse();
    const b = exteriorWallFits(fits, { outline: [...clockwise, clockwise[0]!], thicknessMm: 300 });
    expect(b.map((w) => [w.start, w.end, w.thicknessMm])).toEqual(a.map((w) => [w.start, w.end, w.thicknessMm]));
  });

  it("leaves a wall the scan saw both faces of as it was, and keeps the order", () => {
    const walls = exteriorWallFits(fits, { outline: ROOM, thicknessMm: 300 });
    expect(walls).toHaveLength(fits.length);
    fits.forEach((f, i) => {
      if (f.faces === 2) expect(walls[i]).toBe(f);
    });
    const partition = walls.find((w) => w.thicknessMm !== null && w.thicknessMm < 150)!;
    expect(partition).not.toHaveProperty("exterior");
  });

  it("changes nothing the fit returns: the input is not touched, and a face off the outline stays one-face", () => {
    const copy = JSON.stringify(fits);
    // An outline far from the room pairs nothing.
    const away = exteriorWallFits(fits, { outline: ROOM.map((p) => ({ x: p.x + 20000, y: p.y })), thicknessMm: 300 });
    expect(away).toEqual(fits);
    away.forEach((w, i) => expect(w).toBe(fits[i]));
    // An outline 150 mm inside the faces is beyond the 100 mm default, and within a 200 mm tolerance.
    const inset = [{ x: 150, y: 150 }, { x: 5850, y: 150 }, { x: 5850, y: 3850 }, { x: 150, y: 3850 }];
    expect(exterior(exteriorWallFits(fits, { outline: inset, thicknessMm: 300 }))).toHaveLength(0);
    const loose = exterior(exteriorWallFits(fits, { outline: inset, thicknessMm: 300, toleranceMm: 200 }));
    expect(loose).toHaveLength(4);
    for (const w of loose) expect((w as unknown as { outlineOffsetMm: number }).outlineOffsetMm).toBeCloseTo(150, -1);
    expect(JSON.stringify(fits)).toBe(copy);
  });

  it("offsets a non-convex outline outward on every edge, the inner corner's edges too", () => {
    // An L: 6 m along x and y, 2 m deep. The vertex centroid (2.67, 2.67) is outside the L's inner corner, so its
    // edges at y = 2 and x = 2 face away from it: upstream's centroid rule would turn them inward.
    const L = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 2000 }, { x: 2000, y: 2000 }, { x: 2000, y: 6000 }, { x: 0, y: 6000 }];
    const swollen = swellOutline(L, 250);
    expect(swollen.map((e) => ({ x: Math.round(e.outward.x) || 0, y: Math.round(e.outward.y) || 0 }))).toEqual([
      { x: 0, y: -1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: -1, y: 0 },
    ]);
    expect(swollen[2]).toMatchObject({ start: { x: 6000, y: 2250 }, end: { x: 2000, y: 2250 } });

    const noise = seeded(7);
    const out: P3[] = [];
    const ring = [...L, L[0]!];
    for (let i = 0; i + 1 < ring.length; i++) face(noise, ring[i]!.x / 1000, ring[i]!.y / 1000, ring[i + 1]!.x / 1000, ring[i + 1]!.y / 1000, out);
    const walls = exterior(exteriorWallFits(fitOf(out), { outline: L, thicknessMm: 250 }));
    expect(walls).toHaveLength(6);
    const inner = walls.find((w) => Math.abs(w.start.y - w.end.y) < 5 && Math.abs(w.start.y - 2000) < 200)!;
    expect((inner.start.y + inner.end.y) / 2).toBeCloseTo(2125, -1);
    const innerX = walls.find((w) => Math.abs(w.start.x - w.end.x) < 5 && Math.abs(w.start.x - 2000) < 200)!;
    expect((innerX.start.x + innerX.end.x) / 2).toBeCloseTo(2125, -1);
  });

  it("pairs a face with an edge only when parallel and running along it for half its length", () => {
    const seen: WallFit = { start: { x: 1000, y: 0 }, end: { x: 5000, y: 0 }, lengthMm: 4000, thicknessMm: null, faces: 1, residualMm: 2, confidence: 0.45, pointCount: 900 };
    // Turned 10 degrees off the edge: too far from parallel.
    const turned: WallFit = { ...seen, end: { x: 1000 + 4000 * Math.cos(Math.PI / 18), y: 4000 * Math.sin(Math.PI / 18) } };
    // Running mostly past the edge's end.
    const past: WallFit = { ...seen, start: { x: 4000, y: 0 }, end: { x: 9000, y: 0 } };
    const [a, b, c] = exteriorWallFits([seen, turned, past], { outline: ROOM, thicknessMm: 200 });
    expect(a).toMatchObject({ faces: 2, thicknessMm: 200, start: { x: 1000, y: -100 }, end: { x: 5000, y: -100 }, outlineEdge: 0, outlineOffsetMm: 0 });
    expect(b).toBe(turned);
    expect(c).toBe(past);
  });

  it("refuses an outline or thickness it can't use, in words", () => {
    expect(exteriorWallsProblem({ outline: ROOM.slice(0, 2), thicknessMm: 300 })).toMatch(/three corners/);
    expect(exteriorWallsProblem({ outline: [{ x: 0, y: 0 }, { x: 1000, y: 0 }, { x: 2000, y: 0 }], thicknessMm: 300 })).toMatch(/no area/);
    expect(exteriorWallsProblem({ outline: [{ x: 0, y: 0 }, { x: 1000, y: 1000 }, { x: 1000, y: 0 }, { x: 0, y: 1000 }], thicknessMm: 300 })).toMatch(/crosses itself/);
    expect(exteriorWallsProblem({ outline: [{ x: 0, y: 0 }, { x: Number.NaN, y: 0 }, { x: 0, y: 1 }], thicknessMm: 300 })).toMatch(/finite/);
    expect(exteriorWallsProblem({ outline: ROOM, thicknessMm: 0 })).toMatch(/thickness/);
    expect(exteriorWallsProblem({ outline: ROOM, thicknessMm: 300, toleranceMm: -1 })).toMatch(/tolerance/);
    expect(exteriorWallsProblem({ outline: ROOM, thicknessMm: 300 })).toBeNull();
    expect(() => exteriorWallFits(fits, { outline: ROOM, thicknessMm: Number.POSITIVE_INFINITY })).toThrow(RangeError);
  });
});
