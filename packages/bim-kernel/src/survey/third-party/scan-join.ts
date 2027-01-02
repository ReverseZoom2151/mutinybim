/**
 * Join wall candidates (issue #5279, slice 6): tidy the straight walls `fitWallCandidates` proposes before they are
 * placed. Pure geometry on model millimetres: nothing is placed and the model is not read.
 *
 * Three steps, each adapted from Cloud2BIM (Zbirovský and Nežerka, "Cloud2BIM: An open-source automatic pipeline for
 * efficient conversion of large-scale point clouds into IFC format", Automation in Construction 177 (2025) 106303,
 * https://doi.org/10.1016/j.autcon.2025.106303). MIT licence; see LICENSE-Cloud2BIM.txt beside this file.
 *
 * 1. Merge collinear pieces (`merge_collinear_segments` and `segments_collinearity_check` in `aux_functions.py`):
 *    two pieces within an angle tolerance (upstream 3°), whose ends lie within a lateral tolerance of the longer
 *    piece's line (upstream half the thinnest wall) and whose gap along the line is at most `gapMm` (upstream the
 *    thickest wall), become one, repeated until nothing more merges. Changed: the merged wall keeps the longer piece's
 *    direction, its extent is every end projected onto that line and its offset is the length-weighted mean, where
 *    upstream takes the furthest pair of end points. Both ends of the shorter piece must be near the line (upstream,
 *    any point), and pieces must agree in faces seen and thickness, because here they are walls, not faces.
 * 2. Snap junction ends (`adjust_intersections` in `aux_functions.py`): an end within half the thickest wall of where
 *    its line crosses another wall's line moves to that point, which makes L corners and T junctions meet on the
 *    axes. Changed: the crossing must lie on the other wall or within the snap distance past its ends (upstream takes
 *    any crossing of the infinite lines), an end takes only the nearest crossing, every move is worked out from the
 *    same geometry and applied together. Neither the exact moves nor the rounded endpoints may turn a wall
 *    round or collapse it. A snap whose target moved away is put back.
 * 3. Extend open ends (`extend_to_centerline` and `extend_point_on_centerline` in `space_generator.py`): an end
 *    on no other wall runs on along its own line, at most `extendMm` (upstream the snapping distance, 0.5 m by
 *    default), to the nearest wall it meets, or to a corner where another open end meets it the same way. Changed:
 *    an end only runs forward (upstream also looks 1 m back), and an end whose target did not come to meet it is
 *    put back and reported open, never left in the air.
 *
 * Not ported: splitting walls at T junctions (`process_disconnected_walls`), which upstream needs for its room
 * zones; a Mutiny wall ends against another without it.
 *
 * Deterministic and order-free: the same candidates in any order give the same walls, in the same order (longest
 * first), with the same report. The report lists what was merged, snapped and extended, the L, T and in-line
 * junctions that result, and each end still on no other wall.
 */

export interface JoinXY {
  readonly x: number;
  readonly y: number;
}

/** A wall candidate as the join reads it: `WallFit` from `fitWallCandidates` fits. */
export interface JoinWallInput {
  readonly start: JoinXY;
  readonly end: JoinXY;
  readonly thicknessMm: number | null;
  readonly faces: 1 | 2;
  readonly residualMm: number;
  readonly confidence: number;
  readonly pointCount: number;
}

/** A wall after the join, in the same shape as a fit, with the candidates it came from. */
export interface JoinedWall {
  readonly start: JoinXY;
  readonly end: JoinXY;
  readonly lengthMm: number;
  readonly thicknessMm: number | null;
  readonly faces: 1 | 2;
  readonly residualMm: number;
  readonly confidence: number;
  readonly pointCount: number;
  /** Indices of the input candidates this wall is made of, ascending. */
  readonly sources: readonly number[];
}

export type WallEnd = "start" | "end";

/** What the join did. `wall` and `to` are indices into the joined walls. */
export type WallJoinAction =
  | { readonly kind: "merge"; readonly wall: number; readonly sources: readonly number[]; readonly gapsMm: readonly number[] }
  | { readonly kind: "snap" | "extend"; readonly wall: number; readonly end: WallEnd; readonly to: number; readonly movedMm: number; readonly at: JoinXY };

/**
 * Where two joined walls meet. L: an end of each, at an angle. T: `walls[0]`'s end on `walls[1]` away from its
 * ends. I: an end of each, in line (two walls that did not merge, for a different thickness for example).
 */
export interface WallJunction {
  readonly kind: "L" | "T" | "I";
  readonly walls: readonly [number, number];
  readonly at: JoinXY;
}

/** An end that meets no other wall. */
export interface WallOpenEnd {
  readonly wall: number;
  readonly end: WallEnd;
  readonly at: JoinXY;
}

export interface WallJoinOptions {
  /** Largest angle between two pieces that still merge, and below which two walls count as parallel, degrees (3). */
  readonly angleDeg?: number;
  /** Largest distance a piece's ends may sit off the longer piece's line, and thickness difference, to merge, mm (25). */
  readonly lateralMm?: number;
  /** Longest gap along the line two pieces may have between them and still merge, mm (400). */
  readonly gapMm?: number;
  /** Largest distance an end moves to where its line crosses another wall's line, mm (200). */
  readonly snapMm?: number;
  /** Longest run an open end makes along its own line to meet another wall, mm (500; 0 turns it off). */
  readonly extendMm?: number;
}

export interface WallJoinResult {
  readonly walls: readonly JoinedWall[];
  readonly actions: readonly WallJoinAction[];
  readonly junctions: readonly WallJunction[];
  readonly open: readonly WallOpenEnd[];
  /** The tolerances used, defaults filled in. */
  readonly options: Required<WallJoinOptions>;
}

/** The most candidates one join takes. */
export const MAX_JOIN_WALLS = 500;

/** Distance at which an end counts as on a wall, mm: coordinates are rounded to 1 mm. */
const ON_MM = 1.5;

interface Seg {
  x0: number; y0: number; x1: number; y1: number;
  thickness: number | null;
  faces: 1 | 2;
  residual: number;
  confidence: number;
  count: number;
  sources: number[];
  gaps: number[];
}

const len = (s: Seg) => Math.hypot(s.x1 - s.x0, s.y1 - s.y0);
const dir = (s: Seg) => { const l = len(s); return { x: (s.x1 - s.x0) / l, y: (s.y1 - s.y0) / l }; };
const endOf = (s: Seg, e: 0 | 1) => (e === 0 ? { x: s.x0, y: s.y0 } : { x: s.x1, y: s.y1 });
const cross = (a: JoinXY, b: JoinXY) => a.x * b.y - a.y * b.x;
const round = (n: number, digits = 0) => { const f = 10 ** digits; const r = Math.round(n * f) / f; return Object.is(r, -0) ? 0 : r; };
const END: readonly WallEnd[] = ["start", "end"];

/** Where the infinite lines of `a` and `b` cross, or null when they are parallel. */
function crossing(a: Seg, b: Seg): JoinXY | null {
  const ua = { x: a.x1 - a.x0, y: a.y1 - a.y0 };
  const ub = { x: b.x1 - b.x0, y: b.y1 - b.y0 };
  const den = cross(ua, ub);
  if (Math.abs(den) < 1e-9) return null;
  const t = cross({ x: b.x0 - a.x0, y: b.y0 - a.y0 }, ub) / den;
  return { x: a.x0 + ua.x * t, y: a.y0 + ua.y * t };
}

/** Station of `p` along `s` from its start, mm. */
const stationOn = (s: Seg, p: JoinXY) => { const u = dir(s); return (p.x - s.x0) * u.x + (p.y - s.y0) * u.y; };

/** Distance from `p` to the segment `s`. */
function distanceToSeg(s: Seg, p: JoinXY): number {
  const l = len(s);
  const t = Math.max(0, Math.min(l, stationOn(s, p)));
  const u = dir(s);
  return Math.hypot(p.x - (s.x0 + u.x * t), p.y - (s.y0 + u.y * t));
}

function parallel(a: Seg, b: Seg, sinTol: number): boolean {
  return Math.abs(cross(dir(a), dir(b))) <= sinTol;
}

/** The gap along the line if `a` and `b` merge, or null when they don't. */
function mergeGap(a: Seg, b: Seg, o: Required<WallJoinOptions>, sinTol: number): number | null {
  if (a.faces !== b.faces) return null;
  if ((a.thickness === null) !== (b.thickness === null)) return null;
  if (a.thickness !== null && b.thickness !== null && Math.abs(a.thickness - b.thickness) > o.lateralMm) return null;
  if (!parallel(a, b, sinTol)) return null;
  const [base, other] = len(b) > len(a) ? [b, a] : [a, b];
  const u = dir(base);
  const n = { x: -u.y, y: u.x };
  const ends = [endOf(other, 0), endOf(other, 1)];
  if (ends.some((p) => Math.abs((p.x - base.x0) * n.x + (p.y - base.y0) * n.y) > o.lateralMm)) return null;
  const ts = ends.map((p) => (p.x - base.x0) * u.x + (p.y - base.y0) * u.y).sort((p, q) => p - q);
  const gap = Math.max(0, (ts[0] ?? 0) - len(base), -(ts[1] ?? 0));
  return gap <= o.gapMm ? gap : null;
}

function merge(a: Seg, b: Seg, gap: number): Seg {
  const [base, other] = len(b) > len(a) ? [b, a] : [a, b];
  const u = dir(base);
  const n = { x: -u.y, y: u.x };
  const la = len(base); const lb = len(other);
  const mid = { x: (other.x0 + other.x1) / 2, y: (other.y0 + other.y1) / 2 };
  const off = (((mid.x - base.x0) * n.x + (mid.y - base.y0) * n.y) * lb) / (la + lb);
  const ts = [0, la, ...[endOf(other, 0), endOf(other, 1)].map((p) => (p.x - base.x0) * u.x + (p.y - base.y0) * u.y)];
  const t0 = Math.min(...ts); const t1 = Math.max(...ts);
  const count = base.count + other.count;
  return {
    x0: base.x0 + u.x * t0 + n.x * off, y0: base.y0 + u.y * t0 + n.y * off,
    x1: base.x0 + u.x * t1 + n.x * off, y1: base.y0 + u.y * t1 + n.y * off,
    thickness: base.thickness === null || other.thickness === null ? null : (base.thickness * la + other.thickness * lb) / (la + lb),
    faces: base.faces,
    residual: count > 0 ? Math.sqrt((base.residual ** 2 * base.count + other.residual ** 2 * other.count) / count) : Math.max(base.residual, other.residual),
    confidence: (base.confidence * la + other.confidence * lb) / (la + lb),
    count,
    sources: [...base.sources, ...other.sources].sort((p, q) => p - q),
    gaps: [...base.gaps, ...other.gaps, gap].sort((p, q) => p - q),
  };
}

const order = (a: Seg, b: Seg) => len(b) - len(a) || a.x0 - b.x0 || a.y0 - b.y0 || a.x1 - b.x1 || a.y1 - b.y1 || (a.thickness ?? -1) - (b.thickness ?? -1) || (a.sources[0] ?? 0) - (b.sources[0] ?? 0);

// Check both ends as a pair, including the coordinates the caller will actually place.
function keepsSpan(a: JoinXY, b: JoinXY): boolean {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  return Number.isFinite(length) && length >= 1 && (round(a.x) !== round(b.x) || round(a.y) !== round(b.y));
}

function checkInput(w: JoinWallInput, i: number): void {
  const nums = [w?.start?.x, w?.start?.y, w?.end?.x, w?.end?.y];
  if (!nums.every((v) => typeof v === "number" && Number.isFinite(v))) throw new RangeError(`Wall candidate ${i + 1} needs finite start and end coordinates.`);
  if (!keepsSpan(w.start, w.end)) throw new RangeError(`Wall candidate ${i + 1} has non-finite length or is shorter than 1 mm before or after rounding.`);
  if (w.thicknessMm !== null && !(typeof w.thicknessMm === "number" && w.thicknessMm > 0 && Number.isFinite(w.thicknessMm))) throw new RangeError(`Wall candidate ${i + 1} needs a thickness above 0, or null.`);
}

/**
 * Merge collinear wall candidates, snap their L and T junction ends onto each other's axes and run open ends on to a
 * nearby wall, then report what was joined and what was left open. Proposes only.
 */
export function joinWallCandidates(candidates: readonly JoinWallInput[], options: WallJoinOptions = {}): WallJoinResult {
  const o: Required<WallJoinOptions> = {
    angleDeg: options.angleDeg ?? 3,
    lateralMm: options.lateralMm ?? 25,
    gapMm: options.gapMm ?? 400,
    snapMm: options.snapMm ?? 200,
    extendMm: options.extendMm ?? 500,
  };
  for (const [k, v] of Object.entries(o)) if (!(typeof v === "number" && Number.isFinite(v) && v >= 0)) throw new RangeError(`${k} must be a finite number, 0 or more.`);
  if (o.angleDeg >= 45) throw new RangeError("angleDeg must be under 45.");
  if (candidates.length > MAX_JOIN_WALLS) throw new RangeError(`Join at most ${MAX_JOIN_WALLS} wall candidates at once.`);
  candidates.forEach(checkInput);
  const sinTol = Math.sin((o.angleDeg * Math.PI) / 180);

  let segs: Seg[] = candidates.map((w, i) => ({
    x0: w.start.x, y0: w.start.y, x1: w.end.x, y1: w.end.y, thickness: w.thicknessMm, faces: w.faces,
    residual: w.residualMm, confidence: w.confidence, count: w.pointCount, sources: [i], gaps: [],
  })).sort(order);

  // 1. Merge, first mergeable pair in order, until none.
  for (;;) {
    let done = true;
    outer: for (let i = 0; i < segs.length; i++) {
      for (let j = i + 1; j < segs.length; j++) {
        const a = segs[i]; const b = segs[j];
        if (!a || !b) continue;
        const gap = mergeGap(a, b, o, sinTol);
        if (gap === null) continue;
        const merged = merge(a, b, gap);
        if (!keepsSpan(endOf(merged, 0), endOf(merged, 1))) continue;
        segs[i] = merged;
        segs.splice(j, 1);
        done = false;
        break outer;
      }
    }
    if (done) break;
    segs = segs.sort(order);
  }

  type Move = { seg: number; end: 0 | 1; to: number; at: JoinXY; moved: number };
  const moveKeeps = (s: Seg, e: 0 | 1, at: JoinXY) => {
    const fixed = endOf(s, e === 0 ? 1 : 0); const old = endOf(s, e);
    return (at.x - fixed.x) * (old.x - fixed.x) + (at.y - fixed.y) * (old.y - fixed.y) > 0 && keepsSpan(fixed, at);
  };
  const apply = (moves: readonly Move[]) => {
    for (const m of moves) {
      const s = segs[m.seg];
      if (!s) continue;
      if (m.end === 0) { s.x0 = m.at.x; s.y0 = m.at.y; } else { s.x1 = m.at.x; s.y1 = m.at.y; }
    }
  };

  // 2. Snap: each end to the nearest crossing within snapMm, all worked out on the merged geometry.
  const snaps: Move[] = [];
  segs.forEach((s, i) => {
    const pair: Move[] = [];
    for (const e of [0, 1] as const) {
      const p = endOf(s, e);
      let best: Move | undefined;
      for (let j = 0; j < segs.length; j++) {
        const other = segs[j];
        if (!other || j === i || parallel(s, other, sinTol)) continue;
        const x = crossing(s, other);
        if (!x) continue;
        const d = Math.hypot(x.x - p.x, x.y - p.y);
        if (d > o.snapMm) continue;
        const st = stationOn(other, x);
        if (st < -o.snapMm || st > len(other) + o.snapMm) continue;
        if (!moveKeeps(s, e, x)) continue;
        if (!best || d < best.moved) best = { seg: i, end: e, to: j, at: x, moved: d };
      }
      if (best) pair.push(best);
    }
    const start = pair.find((m) => m.end === 0)?.at ?? endOf(s, 0);
    const end = pair.find((m) => m.end === 1)?.at ?? endOf(s, 1);
    // Both ends may have independently picked the same interior crossing.
    // Keep both original ends if the proposed snaps together lose the wall.
    if (keepsSpan(start, end) && (end.x - start.x) * (s.x1 - s.x0) + (end.y - start.y) * (s.y1 - s.y0) > 0) {
      snaps.push(...pair);
    }
  });
  const original = segs.map((s) => ({ ...s }));
  apply(snaps);
  // A corner partner may have chosen another crossing. Restore unsupported
  // snaps together, repeating only if a restoration changed another target.
  for (;;) {
    const unsupported = snaps.filter((m) => {
      const target = segs[m.to];
      return m.moved > 0 && target && distanceToSeg(target, m.at) > ON_MM;
    });
    if (!unsupported.length) break;
    for (const m of unsupported) {
      const source = original[m.seg];
      if (source) m.at = endOf(source, m.end);
      m.moved = 0;
    }
    apply(unsupported);
  }

  // 3. Extend: an end on no wall runs forward to the nearest wall, or to a corner another open end also runs to.
  const onAny = (i: number, p: JoinXY) => segs.some((other, j) => j !== i && distanceToSeg(other, p) <= ON_MM);
  const extends_: Move[] = [];
  if (o.extendMm > 0) {
    const free = (i: number, e: 0 | 1) => { const s = segs[i]; return !!s && !onAny(i, endOf(s, e)); };
    segs.forEach((s, i) => {
      for (const e of [0, 1] as const) {
        if (!free(i, e)) continue;
        const p = endOf(s, e);
        const u = dir(s);
        const out = e === 1 ? u : { x: -u.x, y: -u.y };
        let best: Move | undefined;
        for (let j = 0; j < segs.length; j++) {
          const other = segs[j];
          if (!other || j === i || parallel(s, other, sinTol)) continue;
          const x = crossing(s, other);
          if (!x) continue;
          const t = (x.x - p.x) * out.x + (x.y - p.y) * out.y;
          if (t <= ON_MM || t > o.extendMm) continue;
          const st = stationOn(other, x);
          const l = len(other);
          const onIt = st >= -ON_MM && st <= l + ON_MM;
          const far = st < 0 ? 0 : 1;
          const meets = !onIt && free(j, far) && (st < 0 ? -st : st - l) <= o.extendMm;
          if (!onIt && !meets) continue;
          if (!best || t < best.moved) best = { seg: i, end: e, to: j, at: x, moved: t };
        }
        if (best) extends_.push(best);
      }
    });
    apply(extends_);
    // An end whose corner partner ran elsewhere would stop in the air: put it back.
    for (const m of extends_) {
      const s = segs[m.seg];
      if (!s || onAny(m.seg, endOf(s, m.end))) continue;
      const back = m.moved;
      const u = dir(s);
      const out = m.end === 1 ? u : { x: -u.x, y: -u.y };
      const at = { x: m.at.x - out.x * back, y: m.at.y - out.y * back };
      if (m.end === 0) { s.x0 = at.x; s.y0 = at.y; } else { s.x1 = at.x; s.y1 = at.y; }
      m.moved = -1;
    }
  }

  // Round, sort, and index everything by the final order.
  for (const s of segs) { s.x0 = round(s.x0); s.y0 = round(s.y0); s.x1 = round(s.x1); s.y1 = round(s.y1); }
  const sorted = segs.map((s, i) => ({ s, i })).sort((p, q) => len(q.s) - len(p.s) || p.s.x0 - q.s.x0 || p.s.y0 - q.s.y0 || p.s.x1 - q.s.x1 || p.s.y1 - q.s.y1 || (p.s.sources[0] ?? 0) - (q.s.sources[0] ?? 0));
  const index = new Map(sorted.map(({ i }, k) => [i, k]));
  const final = sorted.map(({ s }) => s);
  const walls: JoinedWall[] = final.map((s) => ({
    start: { x: s.x0, y: s.y0 }, end: { x: s.x1, y: s.y1 }, lengthMm: round(len(s)),
    thicknessMm: s.thickness === null ? null : round(s.thickness), faces: s.faces,
    residualMm: round(s.residual, 1), confidence: round(s.confidence, 2), pointCount: s.count, sources: s.sources,
  }));

  const actions: WallJoinAction[] = [];
  final.forEach((s, k) => { if (s.sources.length > 1) actions.push({ kind: "merge", wall: k, sources: s.sources, gapsMm: s.gaps.map((g) => round(g)) }); });
  const moved = (kind: "snap" | "extend", moves: readonly Move[]) => moves
    .filter((m) => m.moved >= 0.5)
    .map((m) => ({ kind, wall: index.get(m.seg) ?? 0, end: END[m.end] ?? "start", to: index.get(m.to) ?? 0, movedMm: round(m.moved), at: { x: round(m.at.x), y: round(m.at.y) } }))
    .sort((p, q) => p.wall - q.wall || p.end.localeCompare(q.end));
  actions.push(...moved("snap", snaps), ...moved("extend", extends_));

  const junctions: WallJunction[] = [];
  const open: WallOpenEnd[] = [];
  final.forEach((s, a) => {
    for (const e of [0, 1] as const) {
      const p = endOf(s, e);
      let joined = false;
      final.forEach((other, b) => {
        if (a === b || distanceToSeg(other, p) > ON_MM) return;
        joined = true;
        const atEnd = [endOf(other, 0), endOf(other, 1)].some((q) => Math.hypot(q.x - p.x, q.y - p.y) <= ON_MM);
        if (atEnd && b < a) return; // listed once, from the lower index
        junctions.push({ kind: atEnd ? (parallel(s, other, sinTol) ? "I" : "L") : "T", walls: [a, b], at: { x: p.x, y: p.y } });
      });
      if (!joined) open.push({ wall: a, end: END[e] ?? "start", at: { x: p.x, y: p.y } });
    }
  });
  junctions.sort((p, q) => p.walls[0] - q.walls[0] || p.walls[1] - q.walls[1] || p.at.x - q.at.x || p.at.y - q.at.y);
  return { walls, actions, junctions, open, options: o };
}
