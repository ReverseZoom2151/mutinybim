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
  /** Most raster cells allowed (default and maximum 1,000,000). */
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

/** Sliding square window. Reverse the anchor on erosion so even widths do not translate the cloud. */
function filter(grid: Uint8Array, nx: number, ny: number, width: number, dilate: boolean): Uint8Array {
  const left = dilate ? Math.floor(width / 2) : width - 1 - Math.floor(width / 2);
  const right = width - 1 - left;
  const pass = (src: Uint8Array, lines: number, n: number, step: number, stride: number) => {
    const out = new Uint8Array(nx * ny);
    for (let line = 0; line < lines; line++) {
      const start = line * stride;
      let count = 0;
      for (let k = 0; k < right; k++) count += src[start + k * step] ?? 0;
      for (let k = 0; k < n; k++) {
        if (k + right < n) count += src[start + (k + right) * step] ?? 0;
        out[start + k * step] = (dilate ? count > 0 : count === width) ? 1 : 0;
        if (k >= left) count -= src[start + (k - left) * step] ?? 0;
      }
    }
    return out;
  };
  return pass(pass(grid, ny, nx, 1, nx), nx, ny, nx, 1);
}

/**
 * Label edge-connected cells before tracing. Then a diagonal neighbour on a different slab stays
 * separate, while a diagonal contact within this slab is an internal hole touching the perimeter.
 * Walk only the outer ring, starting east along the first occupied cell's south edge. The empty
 * padding around the closed grid guarantees safe neighbour reads. No per-edge adjacency graph.
 */
function largestRegion(grid: Uint8Array, nx: number) {
  const labels = new Int32Array(grid.length);
  const queue = new Int32Array(grid.length);
  const aheadLeft = [0, -1, -nx - 1, -nx] as const;
  const aheadRight = [-nx, 0, -1, -nx - 1] as const;
  const neighbours = [1, nx, -1, -nx] as const;
  let selected = 0;
  let bestArea = 0;
  let outline: ScanOutlinePoint[] = [];
  for (let first = 0; first < grid.length; first++) {
    if (!grid[first] || labels[first]) continue;
    const label = first + 1;
    queue[0] = first;
    labels[first] = label;
    let n = 1;
    for (let k = 0; k < n; k++) {
      for (const step of neighbours) {
        const cell = (queue[k] ?? 0) + step;
        if (!grid[cell] || labels[cell]) continue;
        labels[cell] = label;
        queue[n++] = cell;
      }
    }
    const ring: ScanOutlinePoint[] = [];
    let at = first;
    let d: 0 | 1 | 2 | 3 = 0;
    do {
      at += neighbours[d];
      // Keep this region on the left. Follow the exterior past any corner-touching hole.
      const turn = labels[at + aheadRight[d]] === label ? -1 : labels[at + aheadLeft[d]] === label ? 0 : 1;
      if (turn !== 0) {
        ring.push({ x: at % nx, y: Math.floor(at / nx) });
        d = ((d + turn + 4) % 4) as 0 | 1 | 2 | 3;
      }
    } while (at !== first || d !== 0);
    const area = signedPolygonArea(ring);
    if (area > bestArea) {
      bestArea = area;
      selected = label;
      const start = ring.pop();
      if (start) ring.unshift(start); // start at the component's first cell
      outline = ring;
    }
  }
  return { outline, labels, selected };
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
  return rasterOutlineRegion(points, options)?.fit ?? null;
}

/** Internal: the plane fit must use only the samples of the selected connected component. */
export function rasterOutlineRegion(points: readonly ScanOutlinePoint[], options: RasterOutlineOptions): {
  fit: RasterOutline;
  samples: number[];
} | null {
  const requestedCell = options.cellMm ?? 100;
  const closingMm = options.closingMm ?? 500;
  const maxCells = options.maxCells ?? 1_000_000;
  if (!points.length || !Number.isFinite(requestedCell) || requestedCell <= 0 || !Number.isFinite(closingMm) || closingMm < 0) return null;
  if (!Number.isSafeInteger(maxCells) || maxCells < 16 || maxCells > 1_000_000) return null;
  if (options.simplifyMm !== undefined && (!Number.isFinite(options.simplifyMm) || options.simplifyMm < 0)) return null;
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
  let width = 1;
  let nx = 0;
  let ny = 0;
  for (let tries = 0; tries < 64; tries++) {
    width = Math.max(1, Math.floor(closingMm / cell));
    const pad = Math.floor(width / 2) + 1;
    nx = Math.floor((maxX - minX) / cell) + 1 + 2 * pad;
    ny = Math.floor((maxY - minY) / cell) + 1 + 2 * pad;
    if (nx * ny <= maxCells) break;
    cell *= Math.sqrt((nx * ny) / maxCells) * 1.01;
  }
  if (!Number.isFinite(cell) || !(nx * ny <= maxCells)) return null;
  const pad = Math.floor(width / 2) + 1;
  let grid: Uint8Array = new Uint8Array(nx * ny);
  const index = (p: ScanOutlinePoint) =>
    (Math.floor((p.y - minY) / cell) + pad) * nx + Math.floor((p.x - minX) / cell) + pad;
  for (const p of points) if (Number.isFinite(p.x) && Number.isFinite(p.y)) grid[index(p)] = 1;
  if (width > 1) grid = filter(filter(grid, nx, ny, width, true), nx, ny, width, false);

  const { outline, labels, selected } = largestRegion(grid, nx);
  if (!selected) return null;
  const samples: number[] = [];
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const [k, p] of points.entries()) {
    if (labels[index(p)] !== selected) continue;
    samples.push(k);
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
    y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
  }
  const best = tidy(outline.map(({ x, y }) => ({
    x: Math.min(x1, Math.max(x0, minX + (x - pad) * cell)),
    y: Math.min(y1, Math.max(y0, minY + (y - pad) * cell)),
  })));
  if (best.length < 3) return null;
  let perimeter = 0;
  for (let k = 0; k < best.length; k++) {
    const a = best[k] as ScanOutlinePoint;
    const b = best[(k + 1) % best.length] as ScanOutlinePoint;
    perimeter += Math.hypot(b.x - a.x, b.y - a.y);
  }
  const tol = options.simplifyMm ?? Math.max(cell, 0.0005 * perimeter);
  const rounded = (ring: readonly ScanOutlinePoint[]): ScanOutlinePoint[] =>
    tidy(ring.map((p) => ({ x: Math.round(p.x), y: Math.round(p.y) })));
  const candidates = tol > 0 && best.length > 3 ? [simplifyClosedRing(best, tol), best] : [best];
  for (const candidate of candidates) {
    const outlineMm = rounded(candidate);
    if (outlineMm.length < 3 || areaRingsProblem(outlineMm)) continue;
    const areaMm2 = Math.round(signedPolygonArea(outlineMm));
    if (areaMm2 > 0) return { fit: { outlineMm, areaMm2, cellMm: cell }, samples };
  }
  return null;
}
