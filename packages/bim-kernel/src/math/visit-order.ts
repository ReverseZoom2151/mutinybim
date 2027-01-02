// SPDX-License-Identifier: Apache-2.0
/**
 * The shortest order to visit a set of points from a fixed start: an open path
 * that ends anywhere, an open path to a fixed end, or a closed loop back to the
 * start. Distances are straight (Euclidean) or square-run (rectilinear: the
 * sum of the runs along x, y and z, as a route kept square to the axes
 * would go).
 *
 * Written from the textbook algorithms:
 * - up to {@link VISIT_ORDER_EXACT_MAX} points, Held–Karp dynamic programming
 *   over subsets, which is exact;
 * - above that, nearest-first, then 2-opt (reverse a stretch) and Or-opt (move
 *   a stretch of one to three points, either way round) until neither shortens
 *   the route, with a few fixed double-bridge kicks to leave a poor local
 *   optimum. That is shorter, not a proof of the shortest.
 *
 * Nothing here is random, and ties keep the lower index, so the same input
 * always gives the same order. Coordinates can be in any one length unit;
 * lengths come back in that unit. Pure: it reads nothing and draws nothing.
 */

/** How far apart two points are. */
export type VisitDistance = "straight" | "square";

export interface VisitPoint {
  readonly x: number;
  readonly y: number;
  /** 0 when left out. */
  readonly z?: number;
}

export interface VisitOrderInput {
  /** Where the route starts, such as a source or a supply point. Always first. */
  readonly start: VisitPoint;
  /** The points to visit, each once. */
  readonly points: readonly VisitPoint[];
  /** Where an open route must finish. Not with `loop`. */
  readonly end?: VisitPoint;
  /** Come back to the start after the last point. */
  readonly loop?: boolean;
  /** Default "straight". */
  readonly distance?: VisitDistance;
  /** "auto" (default): exact up to {@link VISIT_ORDER_EXACT_MAX} points. "improved": the local search at any size, to compare. */
  readonly method?: "auto" | "improved";
}

export interface VisitOrderPlan {
  readonly status: "ordered";
  /** "exact" (Held–Karp, the shortest) or "improved" (nearest-first, then 2-opt and Or-opt). */
  readonly method: "exact" | "improved";
  /** Indices into `points`, in visiting order. */
  readonly order: readonly number[];
  /** Each leg in travelled order: start to the first point, between points, then to the end or back to the start. */
  readonly legs: readonly number[];
  readonly total: number;
  /** Nearest-first from the start, for comparison. */
  readonly nearestFirstOrder: readonly number[];
  readonly nearestFirstTotal: number;
}

export type VisitOrderRefusalReason = "too_many_points" | "bad_point" | "end_with_loop" | "bad_distance" | "bad_method";

export interface VisitOrderRefusal {
  readonly status: "refused";
  readonly reason: VisitOrderRefusalReason;
  readonly message: string;
}

/** Held–Karp runs at or below this many points (2^12 × 12 states). */
export const VISIT_ORDER_EXACT_MAX = 12;
/** The most points it orders; more is refused as `too_many_points`. */
export const VISIT_ORDER_MAX_POINTS = 500;

/** Shorter by less than this is a tie, so rounding noise never reorders. */
const EPS = 1e-6;
/** The route's open end: "after the last point". */
const TAIL = -1;

export function visitOrder(input: VisitOrderInput): VisitOrderPlan | VisitOrderRefusal {
  const { start, points, end, loop = false, distance = "straight", method = "auto" } = input;
  if (distance !== "straight" && distance !== "square") {
    return refuse("bad_distance", `distance must be "straight" or "square", not ${JSON.stringify(distance)}.`);
  }
  if (method !== "auto" && method !== "improved") return refuse("bad_method", `method must be "auto" or "improved", not ${JSON.stringify(method)}.`);
  if (loop && end) return refuse("end_with_loop", "A loop comes back to its start, so it can't also have a fixed end. Leave out end, or loop.");
  if (!Array.isArray(points as unknown)) return refuse("bad_point", "points must be a list.");
  if (points.length > VISIT_ORDER_MAX_POINTS) {
    return refuse("too_many_points", `${points.length} points is more than the ${VISIT_ORDER_MAX_POINTS} this orders at once. Split them into groups, such as by room or zone.`);
  }
  const bad = badPoint(start, "start") ?? (end ? badPoint(end, "end") : undefined) ?? points.map((p, i) => badPoint(p, `points[${i}]`)).find(Boolean);
  if (bad) return refuse("bad_point", bad);

  const n = points.length;
  // Node 0 is the start, 1..n the points, n + 1 the end when there is one.
  const nodes: VisitPoint[] = [start, ...points, ...(end ? [end] : [])];
  const size = nodes.length;
  const d = new Float64Array(size * size);
  nodes.forEach((pa, a) => nodes.forEach((pb, b) => { if (b > a) d[a * size + b] = d[b * size + a] = gap(pa, pb, distance); }));
  const D = (a: number, b: number) => d[a * size + b] ?? Infinity;
  const tail = (u: number) => (loop ? D(u, 0) : end ? D(u, n + 1) : 0);
  const edge = (u: number, v: number) => (v === TAIL ? tail(u) : D(u, v));

  const nearest = nearestFirst(n, D);
  const exact = method === "auto" && n <= VISIT_ORDER_EXACT_MAX;
  const found = exact ? heldKarp(n, D, tail) : improve(nearest.slice(), edge);
  // A loop is as long either way round: run it the way that reaches the lower index first.
  const seq = loop && reversedFirst(found) ? found.reverse() : found;
  // A loop with nothing to visit goes nowhere; an open route to a fixed end still has its one leg.
  const closes = Boolean(end) || (loop && n > 0);
  const legs = legsOf(seq, D, tail, closes);
  return {
    status: "ordered",
    method: exact ? "exact" : "improved",
    order: seq.map((node) => node - 1),
    legs,
    total: sum(legs),
    nearestFirstOrder: nearest.map((node) => node - 1),
    nearestFirstTotal: sum(legsOf(nearest, D, tail, closes)),
  };
}

function reversedFirst(seq: readonly number[]): boolean {
  for (let i = 0, j = seq.length - 1; i < seq.length; i++, j--) {
    if (seq[i] !== seq[j]) return (seq[j] ?? 0) < (seq[i] ?? 0);
  }
  return false;
}

function refuse(reason: VisitOrderRefusalReason, message: string): VisitOrderRefusal {
  return { status: "refused", reason, message };
}

function badPoint(p: VisitPoint | undefined, what: string): string | undefined {
  if (!p || typeof p !== "object") return `${what} must be a point with x and y.`;
  const coords = [p.x, p.y, p.z ?? 0];
  if (coords.some((c) => typeof c !== "number" || !Number.isFinite(c))) return `${what} needs finite x and y (and z, when given).`;
  return undefined;
}

function gap(a: VisitPoint, b: VisitPoint, distance: VisitDistance): number {
  const dx = b.x - a.x, dy = b.y - a.y, dz = (b.z ?? 0) - (a.z ?? 0);
  return distance === "square" ? Math.abs(dx) + Math.abs(dy) + Math.abs(dz) : Math.hypot(dx, dy, dz);
}

/** From the start, always on to the closest point not yet visited; a tie goes to the lower index. */
function nearestFirst(n: number, D: (a: number, b: number) => number): number[] {
  const left = new Uint8Array(n + 1).fill(1);
  const seq: number[] = [];
  let at = 0;
  for (let step = 0; step < n; step++) {
    let best = -1, bestLen = Infinity;
    for (let k = 1; k <= n; k++) {
      if (!left[k]) continue;
      const len = D(at, k);
      if (len < bestLen - EPS) { best = k; bestLen = len; }
    }
    left[best] = 0;
    seq.push(best);
    at = best;
  }
  return seq;
}

/**
 * Held–Karp, over what is left: rest[mask][j] is the shortest way from point j
 * through every point in `mask` (j not in it) and on to the route's end.
 * Points are bits 0..n-1 (nodes 1..n). The order is then read forwards from
 * the start, taking the lowest index that still reaches the shortest total,
 * so a tie keeps index order.
 */
function heldKarp(n: number, D: (a: number, b: number) => number, tail: (u: number) => number): number[] {
  if (n === 0) return [];
  const full = (1 << n) - 1;
  const rest = new Float64Array((full + 1) * n).fill(Infinity);
  for (let j = 0; j < n; j++) rest[j] = tail(j + 1);
  for (let mask = 1; mask <= full; mask++) {
    for (let j = 0; j < n; j++) {
      if (mask & (1 << j)) continue;
      let best = Infinity;
      for (let k = 0; k < n; k++) {
        if (!(mask & (1 << k))) continue;
        const cand = D(j + 1, k + 1) + (rest[(mask & ~(1 << k)) * n + k] ?? Infinity);
        if (cand < best) best = cand;
      }
      rest[mask * n + j] = best;
    }
  }
  const seq: number[] = [];
  let left = full, at = 0;
  // rest[0 * n + k] is already the last leg from k.
  const onFrom = (k: number) => D(at, k + 1) + (rest[(left & ~(1 << k)) * n + k] ?? Infinity);
  while (left) {
    let shortest = Infinity;
    for (let k = 0; k < n; k++) if (left & (1 << k)) shortest = Math.min(shortest, onFrom(k));
    let pick = -1;
    for (let k = 0; k < n && pick < 0; k++) if ((left & (1 << k)) && onFrom(k) <= shortest + EPS) pick = k;
    seq.push(pick + 1);
    left &= ~(1 << pick);
    at = pick + 1;
  }
  return seq;
}

/**
 * 2-opt and Or-opt sweeps until neither shortens the route, then a few
 * double-bridge kicks (cut in four, swap the middle two, search again), kept
 * only when they end shorter. The cuts step by the golden ratio, so they are
 * spread evenly and fixed: nothing is random. Fewer kicks as the set grows,
 * so 500 points stays well under a second.
 */
function improve(seq: number[], edge: (u: number, v: number) => number): number[] {
  const n = seq.length;
  let best = localSearch(seq, edge);
  let bestLen = routeLength(best, edge);
  if (n < 8) return best;
  const kicks = Math.min(200, Math.floor(500_000 / (n * n)));
  const PHI = (Math.sqrt(5) - 1) / 2;
  for (let k = 1; k <= kicks; k++) {
    // Three cuts 1 <= a < b < c < n, evenly spread and different each kick.
    const at = (m: number) => ((k * 3 + m) * PHI) % 1;
    const cuts = [at(0), at(1), at(2)].map((f) => 1 + Math.floor(f * (n - 1))).sort((x, y) => x - y);
    const [a = 0, b = 0, c = 0] = cuts;
    if (a === b || b === c) continue;
    const kicked = [...best.slice(0, a), ...best.slice(b, c), ...best.slice(a, b), ...best.slice(c)];
    const found = localSearch(kicked, edge);
    const len = routeLength(found, edge);
    if (len < bestLen - EPS) { best = found; bestLen = len; }
  }
  return best;
}

function localSearch(seq: number[], edge: (u: number, v: number) => number): number[] {
  for (let sweep = 0; sweep < 10_000; sweep++) {
    const a = twoOpt(seq, edge);
    const b = orOpt(seq, edge);
    if (!a && !b) break;
  }
  return seq;
}

function routeLength(seq: readonly number[], edge: (u: number, v: number) => number): number {
  let total = 0, at = 0;
  for (const node of seq) { total += edge(at, node); at = node; }
  return total + edge(at, TAIL);
}

/** The node at i; the start (0) or the open end (TAIL) just outside the points. */
const nodeAt = (seq: readonly number[], i: number) => (i < 0 ? 0 : seq[i] ?? TAIL);
const before = (seq: readonly number[], i: number) => nodeAt(seq, i - 1);
const after = (seq: readonly number[], i: number) => nodeAt(seq, i + 1);

/** Reverse seq[i..k] when joining its ends the other way round is shorter. */
function twoOpt(seq: number[], edge: (u: number, v: number) => number): boolean {
  let moved = false;
  const n = seq.length;
  for (let i = 0; i < n - 1; i++) {
    for (let k = i + 1; k < n; k++) {
      const a = before(seq, i), b = nodeAt(seq, i), c = nodeAt(seq, k), e = after(seq, k);
      if (edge(a, c) + edge(b, e) < edge(a, b) + edge(c, e) - EPS) {
        reverseStretch(seq, i, k);
        moved = true;
      }
    }
  }
  return moved;
}

function reverseStretch(seq: number[], from: number, to: number): void {
  const flipped = seq.slice(from, to + 1).reverse();
  seq.splice(from, flipped.length, ...flipped);
}

/** Move a stretch of one to three points to the best other place, either way round, when that is shorter. */
function orOpt(seq: number[], edge: (u: number, v: number) => number): boolean {
  let moved = false;
  const n = seq.length;
  for (let len = 1; len <= 3; len++) {
    for (let i = 0; i + len <= n; i++) {
      const j = i + len - 1;
      const p = before(seq, i), q = after(seq, j), first = nodeAt(seq, i), last = nodeAt(seq, j);
      const saved = edge(p, first) + edge(last, q) - edge(p, q);
      let bestT = -2, bestRev = false, bestDelta = -EPS;
      // Insert after position t (t = -1: right after the start), skipping the stretch and its own place.
      for (let t = -1; t < n; t++) {
        if (t >= i - 1 && t <= j) continue;
        const x = nodeAt(seq, t), y = nodeAt(seq, t + 1);
        const base = edge(x, y);
        const fwd = edge(x, first) + edge(last, y) - base - saved;
        const rev = edge(x, last) + edge(first, y) - base - saved;
        if (fwd < bestDelta) { bestDelta = fwd; bestT = t; bestRev = false; }
        if (len > 1 && rev < bestDelta) { bestDelta = rev; bestT = t; bestRev = true; }
      }
      if (bestT === -2) continue;
      const stretch = seq.slice(i, j + 1);
      if (bestRev) stretch.reverse();
      seq.splice(i, len);
      const at = bestT < i ? bestT + 1 : bestT - len + 1;
      seq.splice(at, 0, ...stretch);
      moved = true;
    }
  }
  return moved;
}

function legsOf(seq: readonly number[], D: (a: number, b: number) => number, tail: (u: number) => number, closes: boolean): number[] {
  const legs: number[] = [];
  let at = 0;
  for (const node of seq) { legs.push(D(at, node)); at = node; }
  if (closes) legs.push(tail(at));
  return legs;
}

function sum(values: readonly number[]): number {
  let total = 0;
  for (const v of values) total += v;
  return total;
}
