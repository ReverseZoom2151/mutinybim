import { MESH_GEOMETRY, type ImportPoint } from "@permitzip/bim-kernel";
import { GeometryReader } from "./import/geometry";
import { lengthScale } from "./import/read-products";
import type { StepFile } from "./read";

/**
 * Where each object of a round trip is, and how far it moved from the rest of the model (`positions` on the round-trip
 * score). The whole export may sit elsewhere than the original: moved, or turned about the vertical. That is found as
 * the one move that fits the objects best and is not counted. What is left over, object by object, is its drift.
 *
 * An object's position is the centre of its body's box when both files' bodies can be read, else its placement's
 * origin in both. A box is taken in the turned model's own axes, so turning the whole model moves no centre.
 * Only a turn about the vertical is fitted: a tilt counts as drift.
 */

/** Drift up to this, mm, is within tolerance by default. */
export const DRIFT_TOLERANCE_MM = 1;
/** Fewer measured objects than this can't tell a move of the whole model from a move of one object. */
export const DRIFT_MIN_OBJECTS = 3;

/** What an object's position is read from: its body's box centre, or its placement's origin. */
export type PositionBasis = "body" | "placement";

/** An object's shape reduced to what its box needs under any turn about the vertical: its plan's convex hull and its height range, mm. */
export interface ObjectOutline {
  readonly hull: readonly { readonly x: number; readonly y: number }[];
  readonly zMin: number;
  readonly zMax: number;
}

export interface ObjectPositionReading {
  /** The body's outline, null when the body can't be read (or there is none). */
  readonly body: ObjectOutline | null;
  /** The placement's origin, null when it can't be resolved. */
  readonly origin: ImportPoint | null;
}

/** Reads objects' positions out of one file, by STEP id. */
export function positionReader(step: StepFile): (stepId: number) => ObjectPositionReading {
  const geo = new GeometryReader(step, lengthScale(step));
  return (stepId) => {
    const e = step.entities.get(stepId);
    const frame = e ? geo.resolvedPlacement(e.args[5]) : null;
    if (!e || !frame) return { body: null, origin: null };
    let body: ObjectOutline | null = null;
    try {
      const shape = geo.readShape(e.args[6], frame);
      if (!shape.unread || shape.unread === MESH_GEOMETRY) {
        const points: ImportPoint[] = [...shape.points];
        for (const mesh of shape.meshes) for (let i = 0; i + 2 < mesh.positionsMm.length; i += 3) points.push({ x: Number(mesh.positionsMm[i]), y: Number(mesh.positionsMm[i + 1]), z: Number(mesh.positionsMm[i + 2]) });
        // A pipe's box centre is its centreline's: its radius widens it the same on every side.
        for (const disk of shape.sweptDisks) points.push(...disk.pointsMm);
        body = outlineOf(points);
      }
    } catch {
      body = null;
    }
    return { body, origin: frame.o };
  };
}

/** The plan hull and height range of `points`, or null when there are none or one isn't finite. */
export function outlineOf(points: readonly ImportPoint[]): ObjectOutline | null {
  if (points.length === 0 || !points.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z))) return null;
  let zMin = Infinity, zMax = -Infinity;
  for (const p of points) {
    zMin = Math.min(zMin, p.z);
    zMax = Math.max(zMax, p.z);
  }
  return { hull: convexHull(points), zMin, zMax };
}

/** Andrew's monotone chain: the plan corners that bound every point, counter-clockwise. One or two points are their own hull. */
function convexHull(points: readonly ImportPoint[]): { x: number; y: number }[] {
  const sorted = [...new Map(points.map((p) => [`${p.x},${p.y}`, { x: p.x, y: p.y }])).values()].sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length <= 2) return sorted;
  const turn = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const half = (list: readonly { x: number; y: number }[]) => {
    const out: { x: number; y: number }[] = [];
    for (const p of list) {
      while (out.length >= 2 && turn(out[out.length - 2] as { x: number; y: number }, out[out.length - 1] as { x: number; y: number }, p) <= 0) out.pop();
      out.push(p);
    }
    out.pop();
    return out;
  };
  return [...half(sorted), ...half([...sorted].reverse())];
}

/** One object of both files, as it is in the original and in the export. */
export interface DriftPair {
  readonly original: ObjectOutline;
  readonly exported: ObjectOutline;
}

/** The pair to measure an object by: bodies when both read, else placement origins when both resolve, else none. */
export function driftPairOf(original: ObjectPositionReading, exported: ObjectPositionReading): (DriftPair & { readonly basis: PositionBasis }) | null {
  if (original.body && exported.body) return { original: original.body, exported: exported.body, basis: "body" };
  const point = (p: ImportPoint): ObjectOutline => ({ hull: [{ x: p.x, y: p.y }], zMin: p.z, zMax: p.z });
  if (original.origin && exported.origin) return { original: point(original.origin), exported: point(exported.origin), basis: "placement" };
  return null;
}

/** The move of the whole model that is not counted: a turn about the vertical through the file's origin, then a shift, mm. */
export interface WholeModelMove {
  readonly dxMm: number;
  readonly dyMm: number;
  readonly dzMm: number;
  readonly rotationDeg: number;
}

export interface DriftFit {
  readonly move: WholeModelMove;
  /** Each pair's distance, mm, from where the move puts it. */
  readonly driftMm: readonly number[];
  /** The pairs the move was fitted to: all but those that moved more than the tolerance from the rest, while they are most. */
  readonly fittedTo: number;
}

interface Point3 { readonly x: number; readonly y: number; readonly z: number }

/** The centre of `o`'s box once turned by `angle` about the vertical through the origin. */
function turnedCentre(o: ObjectOutline, cos: number, sin: number): Point3 {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of o.hull) {
    const x = p.x * cos - p.y * sin, y = p.x * sin + p.y * cos;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return { x: (minX + maxX) / 2, y: (minY + maxY) / 2, z: (o.zMin + o.zMax) / 2 };
}

const centreOf = (o: ObjectOutline): Point3 => turnedCentre(o, 1, 0);

/** The turn and shift that best carry `from` onto `to` (least squares, in plan; height by the mean). */
function fitOn(pairs: readonly DriftPair[], use: readonly number[], targets: readonly Point3[]): { angle: number; t: Point3 } {
  let angle = 0;
  const centres = (a: number) => {
    const cos = Math.cos(a), sin = Math.sin(a);
    return use.map((i) => turnedCentre((pairs[i] as DriftPair).original, cos, sin));
  };
  // A box's centre follows a turn exactly only for a shape symmetric about it, so the turn is found again from the turned boxes until it settles.
  for (let round = 0; round < 32; round++) {
    const from = centres(angle);
    const to = use.map((i) => targets[i] as Point3);
    const n = from.length;
    const fx = from.reduce((s, p) => s + p.x, 0) / n, fy = from.reduce((s, p) => s + p.y, 0) / n;
    const tx = to.reduce((s, p) => s + p.x, 0) / n, ty = to.reduce((s, p) => s + p.y, 0) / n;
    let cross = 0, dot = 0;
    for (let k = 0; k < n; k++) {
      const a = from[k] as Point3, b = to[k] as Point3;
      const ax = a.x - fx, ay = a.y - fy, bx = b.x - tx, by = b.y - ty;
      cross += ax * by - ay * bx;
      dot += ax * bx + ay * by;
    }
    const step = cross === 0 && dot === 0 ? 0 : Math.atan2(cross, dot);
    angle += step;
    if (Math.abs(step) < 1e-13) break;
  }
  const from = centres(angle);
  const to = use.map((i) => targets[i] as Point3);
  const n = from.length;
  const mean = (f: (k: number) => number) => {
    let s = 0;
    for (let k = 0; k < n; k++) s += f(k);
    return s / n;
  };
  return { angle, t: { x: mean((k) => (to[k] as Point3).x - (from[k] as Point3).x), y: mean((k) => (to[k] as Point3).y - (from[k] as Point3).y), z: mean((k) => (to[k] as Point3).z - (from[k] as Point3).z) } };
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000 + 0;

/**
 * Fit the one move of the whole model and measure each pair's drift from it. Objects that moved more than `toleranceMm`
 * from the rest are left out of the fit and it is done again (never more than half of them at once), so one moved
 * object doesn't pull the fit and show its drift on the others. Null for fewer than `DRIFT_MIN_OBJECTS` pairs.
 */
export function fitDrift(pairs: readonly DriftPair[], toleranceMm = DRIFT_TOLERANCE_MM): DriftFit | null {
  if (pairs.length < DRIFT_MIN_OBJECTS) return null;
  const targets = pairs.map((p) => centreOf(p.exported));
  const all = pairs.map((_, i) => i);
  const measure = (fit: { angle: number; t: Point3 }) => {
    const cos = Math.cos(fit.angle), sin = Math.sin(fit.angle);
    return pairs.map((p, i) => {
      const c = turnedCentre(p.original, cos, sin), q = targets[i] as Point3;
      return Math.hypot(q.x - (c.x + fit.t.x), q.y - (c.y + fit.t.y), q.z - (c.z + fit.t.z));
    });
  };
  let use = all;
  let fit = fitOn(pairs, use, targets);
  let drift = measure(fit);
  for (let round = 0; round < 32; round++) {
    // Those within the tolerance, or, while more than half are out of it, the nearer half: the fit then moves towards
    // the objects that agree with each other, and away from the one that moved.
    const sorted = [...drift].sort((x, y) => x - y);
    const limit = Math.max(toleranceMm, sorted[Math.floor((sorted.length - 1) / 2)] ?? 0) + 1e-9;
    const within = all.filter((i) => (drift[i] as number) <= limit);
    if (within.length === use.length && within.every((i, k) => use[k] === i)) break;
    if (within.length < DRIFT_MIN_OBJECTS) break;
    use = within;
    fit = fitOn(pairs, use, targets);
    drift = measure(fit);
  }
  let deg = (fit.angle * 180) / Math.PI;
  deg = ((((deg + 180) % 360) + 360) % 360) - 180;
  return {
    move: { dxMm: round3(fit.t.x), dyMm: round3(fit.t.y), dzMm: round3(fit.t.z), rotationDeg: Math.round(deg * 1e6) / 1e6 + 0 },
    driftMm: drift.map(round3),
    fittedTo: use.length,
  };
}
