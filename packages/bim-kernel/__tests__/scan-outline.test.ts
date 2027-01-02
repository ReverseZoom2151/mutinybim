/**
 * @jest-environment node
 *
 * #5279 slice 4: a raster outline keeps a slab's inside corners, where the convex hull bridges them.
 */
import { areaRingsProblem, fitHorizontalPlaneCandidates, rasterOutline, readScanCloud, writeLas12, type ScanLink } from "../src";

function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (sigma: number) => sigma * Math.sqrt(-2 * Math.log(Math.max(1e-9, 1 - next()))) * Math.cos(2 * Math.PI * next());
}

/** An L of 10 m by 10 m less its north-east 5 m by 5 m quarter (75 m²), on a 200 mm grid, m. */
function lSlab(z: number, noise = seeded(5279)): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let x = 0; x <= 10 + 1e-9; x += 0.2) {
    for (let y = 0; y <= 10 + 1e-9; y += 0.2) {
      if (x > 5 + 1e-9 && y > 5 + 1e-9) continue;
      out.push([x + noise(0.003), y + noise(0.003), z + noise(0.002)]);
    }
  }
  return out;
}

const link: ScanLink = {
  id: "l-slab",
  label: "Synthetic L-shaped slab",
  digest: `sha384:${"c".repeat(96)}`,
  format: "las",
  units: "m",
  basis: { kind: "file_origin" },
  synthetic: true,
};

/** Twice the signed area is positive for a counter-clockwise ring. */
function signedArea(ring: readonly { x: number; y: number }[]): number {
  let s = 0;
  ring.forEach((a, i) => {
    const b = ring[(i + 1) % ring.length]!;
    s += a.x * b.y - b.x * a.y;
  });
  return s / 2;
}

/** The corners of a counter-clockwise ring that turn right: a convex outline has none. */
function reflex(ring: readonly { x: number; y: number }[]): { x: number; y: number }[] {
  return ring.filter((p, i) => {
    const a = ring[(i - 1 + ring.length) % ring.length]!;
    const b = ring[(i + 1) % ring.length]!;
    return (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x) < 0;
  });
}

describe("a raster outline of a slab", () => {
  const cloud = readScanCloud(writeLas12([...lSlab(0), ...lSlab(3)]), link);

  it("keeps an L-shaped slab's inside corner, within 3% of its area, where the convex hull doesn't", () => {
    const convex = fitHorizontalPlaneCandidates(cloud.points);
    const raster = fitHorizontalPlaneCandidates(cloud.points, { outline: "raster" });
    expect(convex).toHaveLength(2);
    expect(raster).toHaveLength(2);
    for (const [c, r] of convex.map((c, i) => [c, raster[i]!] as const)) {
      expect(r.elevationMm).toBe(c.elevationMm);
      expect(reflex(c.outlineMm)).toHaveLength(0);
      expect(c.areaMm2).toBeGreaterThan(85_000_000);
      expect(reflex(r.outlineMm)).toHaveLength(1);
      expect(r.outlineMm).toHaveLength(6);
      expect(signedArea(r.outlineMm)).toBeGreaterThan(0);
      expect(Math.abs(r.areaMm2 - 75_000_000) / 75_000_000).toBeLessThan(0.03);
      // The inside corner sits within a cell of (5 m, 5 m).
      const [inside] = reflex(r.outlineMm);
      expect(Math.hypot(inside!.x - 5000, inside!.y - 5000)).toBeLessThan(150);
    }
    expect(fitHorizontalPlaneCandidates(cloud.points, { outline: "raster" })).toEqual(raster);
  });

  it("leaves the default output exactly as it was, and convex is the default", () => {
    const before = JSON.stringify(fitHorizontalPlaneCandidates(cloud.points));
    expect(JSON.stringify(fitHorizontalPlaneCandidates(cloud.points, { outline: "convex" }))).toBe(before);
    expect(JSON.stringify(fitHorizontalPlaneCandidates(cloud.points, { outlineCellMm: 50, outlineClosingMm: 900 }))).toBe(before);
  });

  it("refuses an outline method it doesn't know", () => {
    expect(fitHorizontalPlaneCandidates(cloud.points, { outline: "alpha" as "raster" })).toEqual([]);
  });

  it("closes gaps narrower than the kernel and keeps the largest region", () => {
    // A 4 m square on a 300 mm grid, and a 1 m square 3 m away.
    const pts: { x: number; y: number }[] = [];
    for (let x = 0; x <= 4000; x += 300) for (let y = 0; y <= 4000; y += 300) pts.push({ x, y });
    for (let x = 7000; x <= 8000; x += 100) for (let y = 0; y <= 1000; y += 100) pts.push({ x, y });
    const closed = rasterOutline(pts, { cellMm: 100, closingMm: 500 });
    expect(closed).not.toBeNull();
    expect(closed!.outlineMm.every((p) => p.x <= 4000)).toBe(true);
    expect(closed!.outlineMm).toHaveLength(4);
    expect(Math.abs(closed!.areaMm2 - 3900 * 3900) / (3900 * 3900)).toBeLessThan(0.03);
    // Without closing the 300 mm grid is separate cells: the largest region is the 1 m square.
    const open = rasterOutline(pts, { cellMm: 100, closingMm: 0 });
    expect(open!.outlineMm.every((p) => p.x >= 7000)).toBe(true);
  });

  it("uses the stated width and fits only the selected component, including its height and extents", () => {
    const slab = (x0: number, width: number, z: number) => {
      const out: number[] = [];
      for (let x = x0; x <= x0 + width; x += 100) for (let y = 0; y <= 2000; y += 100) out.push(x, y, z);
      return out;
    };
    const first = slab(0, 2000, 0);
    for (const width of [400, 500]) {
      const options = { outline: "raster" as const, outlineClosingMm: width };
      const alone = fitHorizontalPlaneCandidates(first, options);
      expect(alone[0]).toMatchObject({ pointCount: 441, areaMm2: 4_000_000, elevationMm: 0 });
      const separate = [...first, ...slab(2100 + width, 1000, 10)];
      expect(fitHorizontalPlaneCandidates(separate, options)).toEqual(alone);
      expect(fitHorizontalPlaneCandidates(separate, { ...options, minPoints: 500 })).toEqual([]);
      const joined = [...first, ...slab(2000 + width, 1000, 10)];
      expect(fitHorizontalPlaneCandidates(joined, options)[0]?.pointCount).toBe(672);
    }
  });

  it("traces past a void touching the outer corner without returning a self-touching floor", () => {
    const pts: { x: number; y: number }[] = [];
    for (let y = 0; y < 12; y++) for (let x = 0; x < 12; x++) {
      if ((x >= 8 && y >= 8) || (x >= 4 && y >= 4 && x < 8 && y < 8)) continue;
      pts.push({ x: x * 100, y: y * 100 });
    }
    const fit = rasterOutline(pts, { closingMm: 0 })!;
    expect(areaRingsProblem(fit.outlineMm)).toBeNull();
    expect(fit.areaMm2).toBe(1100 ** 2 - 300 ** 2);
    expect(rasterOutline(pts.reverse(), { closingMm: 0 })).toEqual(fit);
  });

  it("keeps slabs meeting at only one corner separate even at survey coordinates", () => {
    const points: { x: number; y: number }[] = [];
    for (let y = 0; y < 17; y++) for (let x = 0; x < 17; x++) {
      if ((x < 11) === (y < 11)) points.push({ x: 6e9 + x * 100, y: 8e9 + y * 100 });
    }
    expect(rasterOutline(points, { closingMm: 0 })?.areaMm2).toBe(1_000_000);
    const fit = fitHorizontalPlaneCandidates(points.flatMap(({ x, y }) => [x, y, 0]), { outline: "raster", outlineClosingMm: 0, minAreaMm2: 800_000 });
    expect(fit[0]?.areaMm2).toBe(1_000_000);
  });

  it("returns null for no points and out-of-range options, and coarsens a raster past its cap", () => {
    expect(rasterOutline([])).toBeNull();
    expect(rasterOutline([{ x: 0, y: 0 }], { cellMm: 0 })).toBeNull();
    expect(rasterOutline([{ x: 0, y: 0 }], { closingMm: -1 })).toBeNull();
    const big = [{ x: 0, y: 0 }, { x: 100_000, y: 0 }, { x: 0, y: 100_000 }];
    const coarse = rasterOutline(big, { cellMm: 10, closingMm: 0, maxCells: 10_000 });
    expect(coarse === null || coarse.cellMm > 10).toBe(true);
  });
});
