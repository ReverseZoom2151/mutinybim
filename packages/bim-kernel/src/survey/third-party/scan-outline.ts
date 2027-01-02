/**
 * A slab or floor outline that follows the points, concave corners included, where a convex hull would bridge an L
 * or a U. The points are binned into an occupancy raster, the raster is closed (dilated, then eroded) so gaps between
 * sampled points fill in, the largest outer boundary is traced along cell edges and the trace is simplified with
 * Douglas–Peucker.
 *
 * Adapted from `create_hull_from_histogram` and `smooth_contour` in Cloud2BIM's `aux_functions.py` (MIT, Copyright
 * (c) 2025 Václav Nežerka, revision cfb10b09ee7a53ac348c65b7e8f0ce8728f9852e; see `LICENSE-Cloud2BIM.txt` beside this file),
 * the method of Zbirovský and Nežerka, "Cloud2BIM", Automation in Construction 177 (2025) 106303,
 * doi:10.1016/j.autcon.2025.106303. Changed from upstream: written in TypeScript with no image library; the boundary is
 * traced on cell edges and held to the points' own extent instead of shifting the mask by a cell; the closing is one
 * square kernel of `closingMm` (upstream uses 1 to 1.5 m); and the simplification tolerance is the larger of one cell
 * and upstream's 0.0005 of the perimeter.
 */
import { areaRingsProblem } from "../../placement/area-holes";
import { signedPolygonArea } from "../../placement/area-pieces";
import { simplifyClosedRing } from "../../placement/simplify-area";

export interface ScanOutlinePoint {
  readonly x: number;
  readonly y: number;
}

export interface RasterOutlineOptions {
  /** Raster cell size, mm (default 100). Coarsened when the raster would pass `maxCells`. */
  readonly cellMm?: number;
  /** Width of the square closing kernel, mm (default 500): gaps between points narrower than this fill in. */
  readonly closingMm?: number;
  /** Douglas–Peucker tolerance, mm (default the larger of one cell and 0.0005 of the traced perimeter). */
  readonly simplifyMm?: number;
  /** Most raster cells allowed (default 1,000,000). */
  readonly maxCells?: number;
}

export interface RasterOutline {
  /** Counter-clockwise outline corners, model mm rounded to 1 mm. */
  readonly outlineMm: readonly ScanOutlinePoint[];
  /** Plan area of `outlineMm`, mm². */
  readonly areaMm2: number;
  /** The cell size used, mm. */
  readonly cellMm: number;
}

/** Directions along cell edges: +x, +y, -x, -y. */
const DX = [1, 0, -1, 0] as const;
const DY = [0, 1, 0, -1] as const;

/** Square max (dilate) or min (erode) filter of half-width `r` cells, separable, outside the grid counting as empty. */
function filter(grid: Uint8Array, nx: number, ny: number, r: number, max: boolean): Uint8Array {
  const pass = (src: Uint8Array, alongX: boolean): Uint8Array => {
    const out = new Uint8Array(nx * ny);
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        let v = max ? 0 : 1;
        for (let k = -r; k <= r; k++) {
          const a = alongX ? i + k : i;
          const b = alongX ? j : j + k;
          const s = a < 0 || b < 0 || a >= nx || b >= ny ? 0 : (src[b * nx + a] ?? 0);
          if (max ? s === 1 : s === 0) { v = max ? 1 : 0; break; }
        }
        out[j * nx + i] = v;
      }
    }
    return out;
  };
  return pass(pass(grid, true), false);
}

/**
 * Every boundary loop of the occupied cells, as grid-vertex corners. Each edge keeps the occupied cell on its left, so
 * outer boundaries run counter-clockwise and holes clockwise. Where two loops meet at a corner the trace turns left,
 * so cells touching only at a corner stay apart.
 */
function boundaryLoops(grid: Uint8Array, nx: number, ny: number): [number, number][][] {
  const filled = (i: number, j: number) => i >= 0 && j >= 0 && i < nx && j < ny && grid[j * nx + i] === 1;
  const vw = nx + 1;
  const key = (i: number, j: number) => j * vw + i;
  // Outgoing edges per start vertex, at most two, each used once.
  const out = new Map<number, { d: number; used: boolean }[]>();
  const add = (i: number, j: number, d: number) => {
    const k = key(i, j);
    const list = out.get(k);
    if (list) list.push({ d, used: false }); else out.set(k, [{ d, used: false }]);
  };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!filled(i, j)) continue;
      if (!filled(i, j - 1)) add(i, j, 0);
      if (!filled(i + 1, j)) add(i + 1, j, 1);
      if (!filled(i, j + 1)) add(i + 1, j + 1, 2);
      if (!filled(i - 1, j)) add(i, j + 1, 3);
    }
  }
  /** The edge out of a vertex for one arriving along `d`: left, else straight, else right. */
  const next = (edges: readonly { d: number; used: boolean }[], d: number) => {
    for (const want of [(d + 1) % 4, d, (d + 3) % 4]) {
      const e = edges.find((x) => x.d === want);
      if (e) return e;
    }
    return undefined;
  };
  const loops: [number, number][][] = [];
  for (const s of [...out.keys()].sort((a, b) => a - b)) {
    for (const start of out.get(s) ?? []) {
      if (start.used) continue;
      start.used = true;
      let d = start.d;
      let i = s % vw;
      let j = Math.floor(s / vw);
      const loop: [number, number][] = [[i, j]];
      for (let guard = 0; guard < 4 * (nx + 1) * (ny + 1); guard++) {
        i += DX[d] as number;
        j += DY[d] as number;
        const e = next(out.get(key(i, j)) ?? [], d);
        if (!e || e.used) break;
        e.used = true;
        if (e.d !== d) loop.push([i, j]);
        d = e.d;
      }
      if (loop.length >= 4) loops.push(loop);
    }
  }
  return loops;
}

/** Corners that repeat the one before or sit on a straight line between their neighbours, taken out. */
function tidy(ring: readonly ScanOutlinePoint[]): ScanOutlinePoint[] {
  let pts = ring.filter((p, k) => {
    const q = ring[(k + 1) % ring.length] as ScanOutlinePoint;
    return p.x !== q.x || p.y !== q.y;
  });
  for (let changed = true; changed && pts.length > 3;) {
    changed = false;
    const keep = pts.filter((p, k) => {
      const a = pts[(k - 1 + pts.length) % pts.length] as ScanOutlinePoint;
      const b = pts[(k + 1) % pts.length] as ScanOutlinePoint;
      return Math.abs((p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x)) > 1e-6;
    });
    if (keep.length !== pts.length) { pts = keep; changed = true; }
  }
  return pts;
}

/**
 * The outline of the largest region the points cover, counter-clockwise, concave corners kept. Null when there are no
 * points, the options are out of range or no region with three corners is found. Deterministic.
 */
export function rasterOutline(points: readonly ScanOutlinePoint[], options: RasterOutlineOptions = {}): RasterOutline | null {
  const requestedCell = options.cellMm ?? 100;
  const closingMm = options.closingMm ?? 500;
  const maxCells = options.maxCells ?? 1_000_000;
  if (!points.length || !(requestedCell > 0) || !(closingMm >= 0) || !(maxCells >= 16)) return null;
  if (options.simplifyMm !== undefined && !(options.simplifyMm >= 0)) return null;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!(maxX >= minX) || !(maxY >= minY)) return null;
  let cell = requestedCell;
  let r = 0;
  let nx = 0;
  let ny = 0;
  for (let tries = 0; tries < 64; tries++) {
    r = Math.max(0, Math.round(closingMm / cell / 2));
    const pad = r + 1;
    nx = Math.floor((maxX - minX) / cell) + 1 + 2 * pad;
    ny = Math.floor((maxY - minY) / cell) + 1 + 2 * pad;
    if (nx * ny <= maxCells) break;
    cell *= Math.sqrt((nx * ny) / maxCells) * 1.01;
  }
  if (nx * ny > maxCells) return null;
  const pad = r + 1;
  let grid: Uint8Array = new Uint8Array(nx * ny);
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const i = Math.floor((p.x - minX) / cell) + pad;
    const j = Math.floor((p.y - minY) / cell) + pad;
    grid[j * nx + i] = 1;
  }
  if (r > 0) grid = filter(filter(grid, nx, ny, r, true), nx, ny, r, false);

  let best: ScanOutlinePoint[] | null = null;
  let bestArea = 0;
  for (const loop of boundaryLoops(grid, nx, ny)) {
    // Held to the points' own extent: a cell edge can sit up to a cell past the last point.
    const ring = tidy(loop.map(([i, j]) => ({
      x: Math.min(maxX, Math.max(minX, minX + (i - pad) * cell)),
      y: Math.min(maxY, Math.max(minY, minY + (j - pad) * cell)),
    })));
    if (ring.length < 3) continue;
    const area = signedPolygonArea(ring);
    if (area > bestArea) { bestArea = area; best = ring; }
  }
  if (!best) return null;

  let perimeter = 0;
  for (let k = 0; k < best.length; k++) {
    const a = best[k] as ScanOutlinePoint;
    const b = best[(k + 1) % best.length] as ScanOutlinePoint;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const tol = options.simplifyMm ?? Math.max(cell, 0.0005 * perimeter);
  let ring = best;
  if (tol > 0 && ring.length > 3) {
    const simplified = tidy(simplifyClosedRing(ring, tol));
    if (simplified.length >= 3 && signedPolygonArea(simplified) > 0 && !areaRingsProblem(simplified)) ring = simplified;
  }
  const rounded = tidy(ring.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
  if (rounded.length < 3) return null;
  const areaMm2 = Math.round(Math.abs(signedPolygonArea(rounded)));
  if (!(areaMm2 > 0)) return null;
  return { outlineMm: rounded, areaMm2, cellMm: cell };
}
