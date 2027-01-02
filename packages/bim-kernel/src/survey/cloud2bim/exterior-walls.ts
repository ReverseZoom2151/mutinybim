/**
 * Exterior walls from a slab outline (#5279, slice 7). A scan taken from inside a building sees only the inner face of
 * each facade, so the wall fit offers those faces with no thickness. Given the slab's outline and a wall thickness the
 * person states, this offsets the outline outward by that thickness and pairs each one-face candidate lying on an
 * outline edge with that edge's offset, so the candidate becomes a two-face exterior wall on the centre line.
 *
 * Adapted from Cloud2BIM's `swell_polygon` and the exterior `group_segments` call in `identify_walls` (aux_functions.py, MIT, Copyright (c)
 * 2025 Václav Nežerka, revision cfb10b09ee7a53ac348c65b7e8f0ce8728f9852e), the method of Zbirovský and Nežerka,
 * "Cloud2BIM: an open-source automatic pipeline for efficient conversion of large-scale point clouds into IFC format",
 * Automation in Construction 177 (2025) 106303, https://doi.org/10.1016/j.autcon.2025.106303. What changed:
 *
 * - The outward side of each edge comes from the outline's signed area, not from the vertex centroid, so the edges of a
 *   non-convex outline (an L or a U) offset outward too.
 * - Only faces the fit saw alone are paired; a wall the scan saw both faces of is left as it is. Upstream groups every
 *   leftover facade segment again with the offset edges.
 * - A face pairs with an edge when it is parallel within 5 degrees (upstream's angle tolerance), its middle lies within
 *   `toleranceMm` of the edge, and at least half its length runs along the edge. Upstream asks for any two endpoints
 *   within the largest wall thickness and an overlap of that thickness.
 * - The thickness is the one the person stated, not the mean distance between the face and the offset edge: the outer
 *   face is the seen face moved out by that thickness, so an outline drawn a few millimetres off the face does not
 *   change the wall. How far the face sits from the edge is reported as `outlineOffsetMm`.
 * - The wall runs the seen face's length, not the longer of the two segments.
 * - The thickness has no default and must be stated. Upstream's driver (cloud2entities.py) passes a hard-coded 0.45 m
 *   and ignores the configured `exterior_walls_thickness`; that is not carried over.
 *
 * Pure geometry on model millimetres: it proposes, it places nothing.
 */

import type { WallFit } from "../scan-fit";

/** A point in plan, model mm. */
export interface ExteriorOutlinePoint {
  readonly x: number;
  readonly y: number;
}

/** One outline edge moved outward by the stated thickness. */
export interface SwollenEdge {
  /** Index of the edge: from outline point `edge` to the next. */
  readonly edge: number;
  readonly start: ExteriorOutlinePoint;
  readonly end: ExteriorOutlinePoint;
  /** Unit normal pointing out of the outline. */
  readonly outward: ExteriorOutlinePoint;
}

export interface ExteriorWallOptions {
  /** The slab's outline in plan, model mm: a closed polygon in either winding. A last point equal to the first is dropped. */
  readonly outline: readonly ExteriorOutlinePoint[];
  /** The exterior walls' thickness, as the person states it, mm. The scan does not measure it. */
  readonly thicknessMm: number;
  /** How far a seen face's middle may sit from an outline edge and still pair with it, mm (default 100). */
  readonly toleranceMm?: number;
}

/** A one-face candidate paired with the offset outline: a two-face exterior wall on the centre line. */
export interface ExteriorWallFit extends WallFit {
  readonly faces: 2;
  readonly thicknessMm: number;
  readonly exterior: true;
  /** The thickness is the person's stated input; only the inner face was seen. */
  readonly thicknessSource: "stated";
  /** Index of the outline edge the face paired with. */
  readonly outlineEdge: number;
  /** How far the seen face's middle sits outside the outline edge, mm (negative: inside), to 0.1 mm. */
  readonly outlineOffsetMm: number;
}

const DEFAULT_TOLERANCE_MM = 100;
/** Cloud2BIM's `group_segments` angle tolerance. */
const ANGLE_TOLERANCE_DEG = 5;
const MAX_OUTLINE_POINTS = 1000;
const MAX_THICKNESS_MM = 1500;

function round(n: number, places = 0): number {
  const f = 10 ** places;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/** The outline's corners with a repeated closing point dropped. */
function corners(outline: readonly ExteriorOutlinePoint[]): ExteriorOutlinePoint[] {
  const pts = outline.map((p) => ({ x: p.x, y: p.y }));
  const first = pts[0];
  const last = pts[pts.length - 1];
  if (pts.length > 1 && first && last && first.x === last.x && first.y === last.y) pts.pop();
  return pts;
}

const ORIGIN: ExteriorOutlinePoint = { x: 0, y: 0 };
/** Corner `i` of `pts`, wrapping past the last. */
function corner(pts: readonly ExteriorOutlinePoint[], i: number): ExteriorOutlinePoint {
  return pts[((i % pts.length) + pts.length) % pts.length] ?? ORIGIN;
}

function signedArea(pts: readonly ExteriorOutlinePoint[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = corner(pts, i); const q = corner(pts, i + 1);
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

/** Whether segments p1p2 and p3p4 cross at a point inside both (touching ends do not count). */
function properlyCross(p1: ExteriorOutlinePoint, p2: ExteriorOutlinePoint, p3: ExteriorOutlinePoint, p4: ExteriorOutlinePoint): boolean {
  const d1 = cross(p4.x - p3.x, p4.y - p3.y, p1.x - p3.x, p1.y - p3.y);
  const d2 = cross(p4.x - p3.x, p4.y - p3.y, p2.x - p3.x, p2.y - p3.y);
  const d3 = cross(p2.x - p1.x, p2.y - p1.y, p3.x - p1.x, p3.y - p1.y);
  const d4 = cross(p2.x - p1.x, p2.y - p1.y, p4.x - p1.x, p4.y - p1.y);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

/** Why `options` can't make exterior walls, in words for the person, or null when they can. */
export function exteriorWallsProblem(options: ExteriorWallOptions): string | null {
  const given: unknown = options?.outline;
  if (!Array.isArray(given)) return "The exterior outline is a list of plan points.";
  const outline: readonly (ExteriorOutlinePoint | null | undefined)[] = options.outline;
  if (outline.some((p) => !p || !Number.isFinite(p.x) || !Number.isFinite(p.y))) return "Every exterior outline point needs a finite x and y.";
  const pts = corners(options.outline);
  if (pts.length < 3) return "The exterior outline needs at least three corners.";
  if (pts.length > MAX_OUTLINE_POINTS) return `The exterior outline has ${pts.length} corners; at most ${MAX_OUTLINE_POINTS}.`;
  for (let i = 0; i < pts.length; i++) {
    const p = corner(pts, i); const q = corner(pts, i + 1);
    if (p.x === q.x && p.y === q.y) return `Exterior outline corners ${i + 1} and ${((i + 1) % pts.length) + 1} are the same point.`;
  }
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 2; j < pts.length; j++) {
      if (i === 0 && j === pts.length - 1) continue;
      if (properlyCross(corner(pts, i), corner(pts, i + 1), corner(pts, j), corner(pts, j + 1))) return `The exterior outline crosses itself (edges ${i + 1} and ${j + 1}).`;
    }
  }
  if (Math.abs(signedArea(pts)) < 1) return "The exterior outline encloses no area.";
  const t = options.thicknessMm;
  if (!Number.isFinite(t) || !(t > 0) || t > MAX_THICKNESS_MM) return `The stated exterior wall thickness is more than 0 and at most ${MAX_THICKNESS_MM} mm.`;
  const tol = options.toleranceMm ?? DEFAULT_TOLERANCE_MM;
  if (!Number.isFinite(tol) || !(tol > 0) || tol > 1000) return "The exterior outline tolerance is more than 0 and at most 1000 mm.";
  return null;
}

/**
 * Each outline edge moved outward by `thicknessMm` (Cloud2BIM's `swell_polygon`, with the outward side taken from the
 * winding). The edges are not trimmed or joined at the corners: each is a partner face for the faces along it.
 */
export function swellOutline(outline: readonly ExteriorOutlinePoint[], thicknessMm: number): SwollenEdge[] {
  const pts = corners(outline);
  const sign = signedArea(pts) >= 0 ? 1 : -1;
  const edges: SwollenEdge[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = corner(pts, i); const q = corner(pts, i + 1);
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (!(len > 0)) continue;
    // Counter-clockwise (positive area): the right-hand normal points out.
    const outward = { x: (sign * (q.y - p.y)) / len, y: (-sign * (q.x - p.x)) / len };
    edges.push({
      edge: i,
      start: { x: p.x + outward.x * thicknessMm, y: p.y + outward.y * thicknessMm },
      end: { x: q.x + outward.x * thicknessMm, y: q.y + outward.y * thicknessMm },
      outward,
    });
  }
  return edges;
}

/**
 * The fit's candidates with each one-face candidate that lies along an outline edge turned into a two-face exterior
 * wall of the stated thickness, on the outer side of the seen face. Every other candidate is returned as it came, in
 * the same order. Throws when `exteriorWallsProblem` would name a problem.
 */
export function exteriorWallFits(fits: readonly WallFit[], options: ExteriorWallOptions): (WallFit | ExteriorWallFit)[] {
  const problem = exteriorWallsProblem(options);
  if (problem) throw new RangeError(problem);
  const pts = corners(options.outline);
  const t = options.thicknessMm;
  const tol = options.toleranceMm ?? DEFAULT_TOLERANCE_MM;
  const sinTol = Math.sin((ANGLE_TOLERANCE_DEG * Math.PI) / 180);
  const edges = swellOutline(pts, t);
  return fits.map((f) => {
    if (f.faces !== 1) return f;
    const len = Math.hypot(f.end.x - f.start.x, f.end.y - f.start.y);
    if (!(len > 0)) return f;
    const dx = (f.end.x - f.start.x) / len; const dy = (f.end.y - f.start.y) / len;
    const mx = (f.start.x + f.end.x) / 2; const my = (f.start.y + f.end.y) / 2;
    let best: { edge: SwollenEdge; offset: number; overlap: number } | null = null;
    for (const e of edges) {
      const a = corner(pts, e.edge); const b = corner(pts, e.edge + 1);
      const el = Math.hypot(b.x - a.x, b.y - a.y);
      const ux = (b.x - a.x) / el; const uy = (b.y - a.y) / el;
      if (Math.abs(cross(dx, dy, ux, uy)) > sinTol) continue;
      const offset = (mx - a.x) * e.outward.x + (my - a.y) * e.outward.y;
      if (Math.abs(offset) > tol) continue;
      const s0 = (f.start.x - a.x) * ux + (f.start.y - a.y) * uy;
      const s1 = (f.end.x - a.x) * ux + (f.end.y - a.y) * uy;
      const overlap = Math.min(Math.max(s0, s1), el) - Math.max(Math.min(s0, s1), 0);
      if (overlap < 0.5 * len) continue;
      if (!best || Math.abs(offset) < Math.abs(best.offset) || (Math.abs(offset) === Math.abs(best.offset) && overlap > best.overlap)) {
        best = { edge: e, offset, overlap };
      }
    }
    if (!best) return f;
    // The seen face's own normal, turned to the outline's outer side: the wall lies outside the face.
    let nx = -dy; let ny = dx;
    if (nx * best.edge.outward.x + ny * best.edge.outward.y < 0) { nx = -nx; ny = -ny; }
    const start = { x: round(f.start.x + (nx * t) / 2), y: round(f.start.y + (ny * t) / 2) };
    const end = { x: round(f.end.x + (nx * t) / 2), y: round(f.end.y + (ny * t) / 2) };
    const wall: ExteriorWallFit = {
      ...f, start, end, lengthMm: round(Math.hypot(end.x - start.x, end.y - start.y)),
      thicknessMm: round(t), faces: 2, exterior: true, thicknessSource: "stated",
      outlineEdge: best.edge.edge, outlineOffsetMm: round(best.offset, 1),
    };
    return wall;
  });
}
