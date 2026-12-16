import { DEFAULT_UNIT_SYSTEM, lengthText, type UnitSystem } from "../display-units";
import type { UnderlayVectorData } from "./types";

/**
 * Reading a plan's walls and doors from its drawing vectors: the first step
 * of a vector-PDF sheet import (idea bank #4). It only reads. It places
 * nothing in the model and picks no wall or door type.
 *
 * The input is what `parseVectorPdf` (or a DWG/DXF read) returns: line
 * segments in sheet points, curves already flattened into short segments.
 * The caller gives the sheet scale as millimetres of model per sheet point.
 *
 * - A wall is two parallel lines a wall thickness apart that run alongside
 *   each other for longer than that thickness. Its centreline runs between
 *   them. Ends that stop short of a crossing wall are carried to that wall's
 *   centreline, so a room's walls meet at their corners.
 * - A door is a swing arc whose centre carries a straight leaf as long as the
 *   arc's radius, ending at one end of the arc. The centre is the hinge; the
 *   other end of the arc is the strike side of the opening. The leaf may stand
 *   at any angle from 45 to 135 degrees.
 * - A wall broken by a door opening reads as one wall with the door on it.
 *
 * Anything that looks like a door but is not one (a swing arc with no leaf, a
 * door on no wall) is listed in `notes` in plain words, never dropped silently.
 */

export interface PlanReadPoint {
  readonly x: number;
  readonly y: number;
}

export interface PlanReadWall {
  /** Centreline start, model mm from the sheet origin (bottom-left, Y up). */
  readonly start: PlanReadPoint;
  readonly end: PlanReadPoint;
  readonly thicknessMm: number;
}

export interface PlanReadDoor {
  /** Arc centre: where the leaf turns. */
  readonly hinge: PlanReadPoint;
  /** The far side of the opening: the end of the swing arc the leaf does not reach. */
  readonly strike: PlanReadPoint;
  /** The free end of the leaf as drawn. */
  readonly leafTip: PlanReadPoint;
  /** Leaf length (the arc's radius). */
  readonly widthMm: number;
  /** How far the drawn leaf stands open, in degrees. */
  readonly swingDeg: number;
  /** Index into `walls` of the wall the opening is in, or null when it is on none. */
  readonly wallIndex: number | null;
  /** Distance from the wall's start to the middle of the opening, or null when it is on no wall. */
  readonly centerAlongWallMm: number | null;
}

export interface PlanRead {
  readonly walls: readonly PlanReadWall[];
  readonly doors: readonly PlanReadDoor[];
  /** What was seen but not read, in plain words. */
  readonly notes: readonly string[];
}

export interface ReadPlanOptions {
  /** Model millimetres per sheet point: 25.4 / 72 x the scale denominator (17.639 at 1:50). */
  readonly mmPerPoint: number;
  /** Thinnest and thickest wall to read. Default 50 to 600 mm. */
  readonly wallThicknessMm?: readonly [number, number];
  /** Narrowest and widest door leaf to read. Default 500 to 1500 mm. */
  readonly doorWidthMm?: readonly [number, number];
  /** Units the notes print lengths in: the model's (`unitSystemOf(model)`). Default the kernel's default. */
  readonly units?: UnitSystem;
}

interface Line {
  ax: number;
  ay: number;
  bx: number;
  by: number;
}

interface Arc {
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
  readonly p0: PlanReadPoint;
  readonly p1: PlanReadPoint;
  readonly sweepDeg: number;
}

interface WallPiece {
  sx: number;
  sy: number;
  ex: number;
  ey: number;
  readonly t: number;
}

const r1 = (n: number): number => Math.round(n * 10) / 10 + 0;
const pt = (x: number, y: number): PlanReadPoint => ({ x: r1(x), y: r1(y) });
const len = (l: Line): number => Math.hypot(l.bx - l.ax, l.by - l.ay);
const near = (ax: number, ay: number, bx: number, by: number, tol: number): boolean => Math.hypot(bx - ax, by - ay) <= tol;

/** Unit direction of a line, pointing to +x (or +y when vertical), so parallel lines compare by sign-free dot. */
function dir(l: Line): { ux: number; uy: number } {
  const d = len(l) || 1;
  let ux = (l.bx - l.ax) / d;
  let uy = (l.by - l.ay) / d;
  if (ux < -1e-9 || (Math.abs(ux) <= 1e-9 && uy < 0)) {
    ux = -ux;
    uy = -uy;
  }
  return { ux, uy };
}

function circleThrough(a: PlanReadPoint, b: PlanReadPoint, c: PlanReadPoint): { cx: number; cy: number; r: number } | null {
  const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
  if (Math.abs(d) < 1e-9) return null;
  const a2 = a.x * a.x + a.y * a.y;
  const b2 = b.x * b.x + b.y * b.y;
  const c2 = c.x * c.x + c.y * c.y;
  const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
  const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
  return { cx, cy, r: Math.hypot(a.x - cx, a.y - cy) };
}

/** A run of at least four short connected segments whose points all sit on one circle. */
function arcFromChain(chain: readonly Line[]): Arc | null {
  if (chain.length < 4) return null;
  const pts: PlanReadPoint[] = [{ x: chain[0]!.ax, y: chain[0]!.ay }, ...chain.map((l) => ({ x: l.bx, y: l.by }))];
  const c = circleThrough(pts[0]!, pts[Math.floor(pts.length / 2)]!, pts[pts.length - 1]!);
  if (!c) return null;
  const tol = Math.max(0.01 * c.r, 1);
  for (const p of pts) if (Math.abs(Math.hypot(p.x - c.cx, p.y - c.cy) - c.r) > tol) return null;
  // Chords must be short against the radius, or a polygon's corners would pass.
  for (const l of chain) if (len(l) > 0.35 * c.r) return null;
  let sweep = 0;
  for (const l of chain) {
    const a0 = Math.atan2(l.ay - c.cy, l.ax - c.cx);
    const a1 = Math.atan2(l.by - c.cy, l.bx - c.cx);
    let da = a1 - a0;
    while (da > Math.PI) da -= 2 * Math.PI;
    while (da < -Math.PI) da += 2 * Math.PI;
    sweep += da;
  }
  return { cx: c.cx, cy: c.cy, r: c.r, p0: pts[0]!, p1: pts[pts.length - 1]!, sweepDeg: Math.abs((sweep * 180) / Math.PI) };
}

/** Merge collinear lines that touch or overlap into one. */
function mergeCollinear(lines: readonly Line[], tol: number): Line[] {
  const out: Line[] = [];
  const used = new Array<boolean>(lines.length).fill(false);
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const { ux, uy } = dir(lines[i]!);
    const ox = lines[i]!.ax;
    const oy = lines[i]!.ay;
    const along = (x: number, y: number) => (x - ox) * ux + (y - oy) * uy;
    const off = (x: number, y: number) => -(x - ox) * uy + (y - oy) * ux;
    let lo = Math.min(along(lines[i]!.ax, lines[i]!.ay), along(lines[i]!.bx, lines[i]!.by));
    let hi = Math.max(along(lines[i]!.ax, lines[i]!.ay), along(lines[i]!.bx, lines[i]!.by));
    let grew = true;
    while (grew) {
      grew = false;
      for (let j = 0; j < lines.length; j++) {
        if (used[j]) continue;
        const l = lines[j]!;
        const d = dir(l);
        if (Math.abs(d.ux * uy - d.uy * ux) > 0.01) continue;
        if (Math.abs(off(l.ax, l.ay)) > tol || Math.abs(off(l.bx, l.by)) > tol) continue;
        const a = along(l.ax, l.ay);
        const b = along(l.bx, l.by);
        if (Math.min(a, b) > hi + tol || Math.max(a, b) < lo - tol) continue;
        lo = Math.min(lo, a, b);
        hi = Math.max(hi, a, b);
        used[j] = true;
        grew = true;
      }
    }
    out.push({ ax: ox + lo * ux, ay: oy + lo * uy, bx: ox + hi * ux, by: oy + hi * uy });
  }
  return out;
}

/** Pair parallel faces into wall pieces, thinnest first; each stretch of a face is used once. */
function pairFaces(lines: readonly Line[], minT: number, maxT: number): WallPiece[] {
  interface Candidate {
    readonly i: number;
    readonly j: number;
    readonly gap: number;
    readonly lo: number;
    readonly hi: number;
    readonly ux: number;
    readonly uy: number;
    readonly ox: number;
    readonly oy: number;
    readonly mid: number;
  }
  const cands: Candidate[] = [];
  for (let i = 0; i < lines.length; i++) {
    const li = lines[i]!;
    const { ux, uy } = dir(li);
    const ox = li.ax;
    const oy = li.ay;
    const along = (x: number, y: number) => (x - ox) * ux + (y - oy) * uy;
    const off = (x: number, y: number) => -(x - ox) * uy + (y - oy) * ux;
    for (let j = i + 1; j < lines.length; j++) {
      const lj = lines[j]!;
      const dj = dir(lj);
      if (Math.abs(dj.ux * uy - dj.uy * ux) > 0.01) continue;
      const oa = off(lj.ax, lj.ay);
      const ob = off(lj.bx, lj.by);
      const gap = Math.abs((oa + ob) / 2);
      if (gap < minT || gap > maxT) continue;
      const lo = Math.max(Math.min(along(li.ax, li.ay), along(li.bx, li.by)), Math.min(along(lj.ax, lj.ay), along(lj.bx, lj.by)));
      const hi = Math.min(Math.max(along(li.ax, li.ay), along(li.bx, li.by)), Math.max(along(lj.ax, lj.ay), along(lj.bx, lj.by)));
      if (hi - lo <= gap) continue;
      cands.push({ i, j, gap, lo, hi, ux, uy, ox, oy, mid: (oa + ob) / 4 });
    }
  }
  cands.sort((a, b) => a.gap - b.gap || a.i - b.i || a.j - b.j);
  // Claimed stretches per line, in that line's own along-coordinates via world points.
  const claimed = new Map<number, Array<readonly [number, number, number, number]>>();
  const overlapsClaim = (k: number, ax: number, ay: number, bx: number, by: number): boolean => {
    for (const [cx0, cy0, cx1, cy1] of claimed.get(k) ?? []) {
      const ux = cx1 - cx0;
      const uy = cy1 - cy0;
      const l2 = ux * ux + uy * uy || 1;
      const ta = ((ax - cx0) * ux + (ay - cy0) * uy) / l2;
      const tb = ((bx - cx0) * ux + (by - cy0) * uy) / l2;
      if (Math.min(ta, tb) < 1 - 1e-6 && Math.max(ta, tb) > 1e-6) return true;
    }
    return false;
  };
  const pieces: WallPiece[] = [];
  for (const c of cands) {
    const nx = -c.uy;
    const ny = c.ux;
    const sx = c.ox + c.lo * c.ux;
    const sy = c.oy + c.lo * c.uy;
    const ex = c.ox + c.hi * c.ux;
    const ey = c.oy + c.hi * c.uy;
    if (overlapsClaim(c.i, sx, sy, ex, ey) || overlapsClaim(c.j, sx, sy, ex, ey)) continue;
    for (const k of [c.i, c.j]) claimed.set(k, [...(claimed.get(k) ?? []), [sx, sy, ex, ey]]);
    pieces.push({ sx: sx + nx * c.mid, sy: sy + ny * c.mid, ex: ex + nx * c.mid, ey: ey + ny * c.mid, t: c.gap });
  }
  return pieces;
}

/** Carry each wall end that stops short of a crossing wall to that wall's centreline. */
function joinCorners(walls: WallPiece[], tol: number): void {
  for (const w of walls) {
    for (const end of ["s", "e"] as const) {
      let best: { x: number; y: number; d: number } | null = null;
      for (const o of walls) {
        if (o === w) continue;
        const wx = w.ex - w.sx;
        const wy = w.ey - w.sy;
        const ox = o.ex - o.sx;
        const oy = o.ey - o.sy;
        const den = wx * oy - wy * ox;
        const wl = Math.hypot(wx, wy);
        const ol = Math.hypot(ox, oy);
        if (Math.abs(den) < 0.1 * wl * ol) continue;
        const t = ((o.sx - w.sx) * oy - (o.sy - w.sy) * ox) / den;
        const u = ((o.sx - w.sx) * wy - (o.sy - w.sy) * wx) / den;
        const px = w.sx + t * wx;
        const py = w.sy + t * wy;
        const ex = end === "s" ? w.sx : w.ex;
        const ey = end === "s" ? w.sy : w.ey;
        const d = Math.hypot(px - ex, py - ey);
        const reach = (w.t + o.t) / 2 + tol;
        // The crossing must lie off this end (not inside the wall) and within the other wall, give or take its half thickness.
        const beyond = end === "s" ? t <= 0.5 : t >= 0.5;
        const uSlack = (o.t / 2 + tol) / ol;
        if (!beyond || d > reach || u < -uSlack || u > 1 + uSlack) continue;
        if (!best || d < best.d) best = { x: px, y: py, d };
      }
      if (!best) continue;
      if (end === "s") {
        w.sx = best.x;
        w.sy = best.y;
      } else {
        w.ex = best.x;
        w.ey = best.y;
      }
    }
  }
}

function orient(w: WallPiece): WallPiece {
  if (w.ex < w.sx - 1e-6 || (Math.abs(w.ex - w.sx) <= 1e-6 && w.ey < w.sy)) return { sx: w.ex, sy: w.ey, ex: w.sx, ey: w.sy, t: w.t };
  return w;
}

/** Read walls and doors from plan vectors (sheet points) at the given scale. */
export function readPlanFromVectors(vectors: UnderlayVectorData, options: ReadPlanOptions): PlanRead {
  const k = options.mmPerPoint;
  if (!(k > 0) || !Number.isFinite(k)) throw new Error("Give the sheet scale as model millimetres per sheet point (17.639 at 1:50).");
  const [minT, maxT] = options.wallThicknessMm ?? [50, 600];
  const [minW, maxW] = options.doorWidthMm ?? [500, 1500];
  // A quarter point of drawing slack, never less than 1 mm of model.
  const tol = Math.max(1, 0.25 * k);
  const notes: string[] = [];
  const units = options.units ?? DEFAULT_UNIT_SYSTEM;
  const where = (x: number, y: number) => `(${lengthText(x, units)}, ${lengthText(y, units)}) from the sheet origin`;

  const raw: Line[] = vectors.segments.map(([ax, ay, bx, by]) => ({ ax: ax * k, ay: ay * k, bx: bx * k, by: by * k }));

  // 1. Swing arcs: runs of connected short segments on one circle.
  const inArc = new Array<boolean>(raw.length).fill(false);
  const arcs: Arc[] = [];
  let i = 0;
  while (i < raw.length) {
    let j = i + 1;
    while (j < raw.length && near(raw[j - 1]!.bx, raw[j - 1]!.by, raw[j]!.ax, raw[j]!.ay, 1e-6 + 0.002 * k)) j++;
    // A path may run straight into an arc (a leaf drawn on to its swing): take the longest arc from each start.
    let s = i;
    while (s < j) {
      let best: { arc: Arc; e: number } | null = null;
      for (let e = s + 4; e <= j; e++) {
        const arc = arcFromChain(raw.slice(s, e));
        if (!arc) break;
        best = { arc, e };
      }
      if (!best) {
        s++;
        continue;
      }
      arcs.push(best.arc);
      for (let m = s; m < best.e; m++) inArc[m] = true;
      s = best.e;
    }
    i = j;
  }

  // Leaves are matched on the lines as drawn: merged, a leaf would run on into the jamb it stands on.
  const straight = raw.filter((_, n) => !inArc[n]);

  // 2. Doors: an arc whose centre carries a leaf as long as its radius, ending at one end of the arc.
  const leafUsed = new Set<Line>();
  const found: Array<{ hinge: PlanReadPoint; strike: PlanReadPoint; tip: PlanReadPoint; r: number; sweep: number }> = [];
  for (const a of arcs) {
    if (a.r < minW || a.r > maxW) continue;
    const at = where(a.cx, a.cy);
    if (a.sweepDeg < 45 || a.sweepDeg > 135) {
      notes.push(`A ${Math.round(a.sweepDeg)} degree arc centred at ${at} is not read as a door swing: a swing is drawn between 45 and 135 degrees.`);
      continue;
    }
    let match: { leaf: Line; tip: PlanReadPoint; strike: PlanReadPoint } | null = null;
    for (const l of straight) {
      if (leafUsed.has(l) || Math.abs(len(l) - a.r) > Math.max(tol, 0.02 * a.r)) continue;
      const ends: Array<[number, number, number, number]> = [
        [l.ax, l.ay, l.bx, l.by],
        [l.bx, l.by, l.ax, l.ay],
      ];
      for (const [hx, hy, tx, ty] of ends) {
        if (!near(hx, hy, a.cx, a.cy, tol)) continue;
        if (near(tx, ty, a.p0.x, a.p0.y, tol)) match = { leaf: l, tip: a.p0, strike: a.p1 };
        else if (near(tx, ty, a.p1.x, a.p1.y, tol)) match = { leaf: l, tip: a.p1, strike: a.p0 };
        if (match) break;
      }
      if (match) break;
    }
    if (!match) {
      notes.push(`A door swing centred at ${at} has no leaf line from its centre to the end of the arc, so it was not read as a door. Draw the leaf, or place this door by hand.`);
      continue;
    }
    leafUsed.add(match.leaf);
    found.push({ hinge: { x: a.cx, y: a.cy }, strike: match.strike, tip: match.tip, r: a.r, sweep: a.sweepDeg });
  }

  // 3. Walls: paired faces, corners joined, pieces either side of a door opening made one.
  let pieces = pairFaces(mergeCollinear(straight.filter((l) => !leafUsed.has(l)), tol), minT, maxT);
  joinCorners(pieces, tol);
  pieces = pieces.map(orient);

  const opensOnto = (w: WallPiece, d: (typeof found)[number]): { lo: number; hi: number } | null => {
    const wl = Math.hypot(w.ex - w.sx, w.ey - w.sy) || 1;
    const ux = (w.ex - w.sx) / wl;
    const uy = (w.ey - w.sy) / wl;
    const off = (p: PlanReadPoint) => Math.abs(-(p.x - w.sx) * uy + (p.y - w.sy) * ux);
    if (off(d.hinge) > w.t / 2 + tol || off(d.strike) > w.t / 2 + tol) return null;
    const a = (d.hinge.x - w.sx) * ux + (d.hinge.y - w.sy) * uy;
    const b = (d.strike.x - w.sx) * ux + (d.strike.y - w.sy) * uy;
    return { lo: Math.min(a, b), hi: Math.max(a, b) };
  };

  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let p = 0; p < pieces.length; p++) {
      for (let q = 0; q < pieces.length; q++) {
        if (p === q) continue;
        const a = pieces[p]!;
        const b = pieces[q]!;
        if (Math.abs(a.t - b.t) > tol) continue;
        const al = Math.hypot(a.ex - a.sx, a.ey - a.sy) || 1;
        const ux = (a.ex - a.sx) / al;
        const uy = (a.ey - a.sy) / al;
        const off = (x: number, y: number) => Math.abs(-(x - a.sx) * uy + (y - a.sy) * ux);
        if (off(b.sx, b.sy) > tol || off(b.ex, b.ey) > tol) continue;
        const bs = (b.sx - a.sx) * ux + (b.sy - a.sy) * uy;
        if (bs < al - tol) continue;
        // The gap between a's end and b's start must be a door opening on this line.
        const bridged = found.some((d) => {
          const o = opensOnto(a, d);
          return o !== null && o.lo <= al + tol && o.hi >= bs - tol;
        });
        if (!bridged) continue;
        pieces[p] = { sx: a.sx, sy: a.sy, ex: b.ex, ey: b.ey, t: a.t };
        pieces.splice(q, 1);
        merged = true;
        break outer;
      }
    }
  }

  pieces.sort((a, b) => a.sx - b.sx || a.sy - b.sy || a.ex - b.ex || a.ey - b.ey);
  const walls: PlanReadWall[] = pieces.map((w) => ({ start: pt(w.sx, w.sy), end: pt(w.ex, w.ey), thicknessMm: r1(w.t) }));

  const doors: PlanReadDoor[] = found.map((d) => {
    let host: { index: number; center: number } | null = null;
    pieces.forEach((w, index) => {
      if (host) return;
      const o = opensOnto(w, d);
      const wl = Math.hypot(w.ex - w.sx, w.ey - w.sy);
      if (o && o.lo >= -tol && o.hi <= wl + tol) host = { index, center: (o.lo + o.hi) / 2 };
    });
    const h = host as { index: number; center: number } | null;
    if (!h) notes.push(`The door hinged at ${where(d.hinge.x, d.hinge.y)} opens onto no wall that was read; check the wall lines around it.`);
    return {
      hinge: pt(d.hinge.x, d.hinge.y),
      strike: pt(d.strike.x, d.strike.y),
      leafTip: pt(d.tip.x, d.tip.y),
      widthMm: r1(d.r),
      swingDeg: r1(d.sweep),
      wallIndex: h ? h.index : null,
      centerAlongWallMm: h ? r1(h.center) : null,
    };
  });

  return { walls, doors, notes };
}

/** Sheet coordinates are PDF points, with Y up. Model coordinates are mm.
 * The first two controls set the scale and bearing. The others independently check them. */
export interface PlanFrame {
  readonly crop: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly controls: readonly { readonly sheet: PlanReadPoint; readonly modelMm: PlanReadPoint }[];
  readonly toleranceMm: number;
}
export interface RegisteredPlan extends PlanRead {
  readonly mmPerPoint: number;
  readonly residualsMm: readonly number[];
  readonly excludedSegments: number;
  readonly labels: readonly { readonly text: string; readonly at: PlanReadPoint }[];
}

/** Register a single plan window without guessing the page scale or importing insets.
 * Wall and door coordinates are in the checked frame. Notes retain sheet-relative distances. */
export function readRegisteredPlan(vectors: UnderlayVectorData, frame: PlanFrame, units?: UnitSystem): RegisteredPlan {
  const { controls, crop: { minX, minY, maxX, maxY }, toleranceMm } = frame;
  if (![minX, minY, maxX, maxY, toleranceMm].every(Number.isFinite) || minX >= maxX || minY >= maxY || toleranceMm <= 0)
    throw new Error("Give a finite plan window with positive area and a positive check tolerance in mm.");
  const inside = (x: number, y: number) => x >= minX && x <= maxX && y >= minY && y <= maxY;
  if (controls.length < 3 || controls.some(({sheet, modelMm}) =>
    ![sheet.x, sheet.y, modelMm.x, modelMm.y].every(Number.isFinite) || !inside(sheet.x, sheet.y)))
    throw new Error("Give at least three finite grid controls inside this plan window.");
  const first = controls[0]!, second = controls[1]!;
  const dx = second.sheet.x - first.sheet.x, dy = second.sheet.y - first.sheet.y;
  const mx = second.modelMm.x - first.modelMm.x, my = second.modelMm.y - first.modelMm.y;
  const denom = dx * dx + dy * dy;
  const a = (mx * dx + my * dy) / denom, b = (my * dx - mx * dy) / denom;
  const mmPerPoint = Math.hypot(a, b);
  if (!Number.isFinite(mmPerPoint) || mmPerPoint <= 0 || Math.hypot(mx, my) <= toleranceMm)
    throw new Error("Choose two distinct grid controls for the baseline.");
  const at = (x: number, y: number): PlanReadPoint => {
    const u = x - first.sheet.x, v = y - first.sheet.y;
    const point = { x: first.modelMm.x + a * u - b * v, y: first.modelMm.y + b * u + a * v };
    if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) throw new Error("Check the drawing coordinates and grid scale.");
    return point;
  };
  if (!controls.slice(2).some(({sheet}) =>
    Math.abs(dx * (sheet.y - first.sheet.y) - dy * (sheet.x - first.sheet.x)) / Math.sqrt(denom) * mmPerPoint > toleranceMm))
    throw new Error("Check the frame with a third grid control off the baseline.");
  const residualsMm = controls.map(({sheet, modelMm}, i) => {
    const p = at(sheet.x, sheet.y);
    const error = Math.hypot(p.x - modelMm.x, p.y - modelMm.y);
    if (error > toleranceMm) throw new Error(`Grid control ${i + 1} misses by ${error.toFixed(3)} mm. Check the scale and orientation of this plan.`);
    return error;
  });
  const segments = vectors.segments.filter(([x, y, u, v]) => inside(x,y) && inside(u,v));
  if (!segments.length) throw new Error("No complete linework in the plan window. Check the crop.");
  if (segments.length > 5000) throw new Error("Choose a smaller plan window with at most 5000 segments.");
  const read = readPlanFromVectors({ ...vectors, segments }, {mmPerPoint, units});
  const project = (p: PlanReadPoint) => at(p.x / mmPerPoint, p.y / mmPerPoint);
  const labels = (vectors.texts ?? []).filter(t => inside(t.x,t.y) && t.text.trim()).map(t => ({text:t.text.trim(), at:at(t.x,t.y)}));
  const excludedSegments = vectors.segments.length - segments.length;
  const notes = [...read.notes];
  if (excludedSegments) notes.push(`${excludedSegments} segments outside or crossing the window were excluded. Check the plan edges.`);
  if (!labels.length) notes.push("No usable labels were read inside the plan window.");
  return {
    mmPerPoint, residualsMm, excludedSegments, labels, notes,
    walls: read.walls.map(w => ({...w, start:project(w.start), end:project(w.end)})),
    doors: read.doors.map(d => ({...d, hinge:project(d.hinge), strike:project(d.strike), leafTip:project(d.leafTip)})),
  };
}
