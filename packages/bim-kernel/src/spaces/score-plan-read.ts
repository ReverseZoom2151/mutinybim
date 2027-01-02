// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/**
 * Scoring a plan read against an answer key (#5286 slice 1). Pure: reads two
 * plain objects, places nothing and touches no model.
 *
 * The read is what `documents.readPlan` returns, or one level's `plan` from
 * `documents.readPlanSet`. The answer key has the same shape: `walls` with
 * `start` and `end`, `doors` with `hinge`, `strike` and `wallIndex`, and
 * `windows` with `center` and `wallIndex`, all in model millimetres. Ids are
 * optional in the key (`W1`, `D1`, `WIN1`... by position when absent).
 *
 * Each class is matched one to one with an optimal assignment (Hungarian
 * method, shortest augmenting paths with potentials, written for this file).
 * It first keeps as many pairs as the gates allow, then the smallest total
 * cost among those. Ties go to the pairing the solver reaches first, which
 * depends only on the order of the two lists, so the same inputs always give
 * the same pairs.
 *
 * - A wall pair is allowed when the centrelines lie within `wallToleranceMm`
 *   of each other (the mean of each midpoint's distance to the other's line),
 *   their directions differ by at most `angleToleranceDeg`, and their overlap
 *   along the key wall (shared length over combined length) is at least
 *   `minOverlap`. Its cost is the mean endpoint distance, taking whichever end
 *   order is closer, so a wall drawn the other way still matches.
 * - A door or window pair is allowed when their positions (a door's middle,
 *   between hinge and strike; a window's `center`) lie within
 *   `openingToleranceMm`, and their host walls agree: both on no wall, or on
 *   walls that were matched to each other. A key opening without `wallIndex`
 *   is matched on position alone, and its pairs say `hostChecked: false`.
 *
 * Alignment is never applied silently. By default none is applied. With
 * `align: "centroid"` the read is moved so the centroid of its wall ends
 * lands on the key's; with `align: { x, y }` it is moved by that offset. The
 * result always states the method and the offset in mm, and every distance
 * it reports is measured after that move.
 *
 * Prior art: Deng, Du, Nousias and Borrmann, arXiv:2506.07217, measure floor
 * plan reads with one-to-one matching of walls and openings. This is an
 * independent design from the paper's description; no code is used.
 */

export const DEFAULT_PLAN_SCORE_WALL_TOLERANCE_MM = 150;
export const DEFAULT_PLAN_SCORE_ANGLE_TOLERANCE_DEG = 5;
export const DEFAULT_PLAN_SCORE_MIN_OVERLAP = 0.5;
export const DEFAULT_PLAN_SCORE_OPENING_TOLERANCE_MM = 150;
/** Most walls, doors or windows of one class scored at once, in the read or the key. */
export const MAX_PLAN_SCORE_ITEMS = 500;

const point = z.looseObject({ x: z.number(), y: z.number() });
const id = z.string().min(1).optional();
const wallIndex = z.number().int().min(0);

const scoredWall = z.looseObject({ id, start: point, end: point });
const scoredDoor = z.looseObject({ id, hinge: point, strike: point, wallIndex: wallIndex.nullable().optional() });
const scoredWindow = z.looseObject({ id, center: point, wallIndex: wallIndex.nullable().optional() });

/** The part of a plan read, or of its answer key, that scoring reads. Extra fields are kept and ignored. */
export const planScoreInputSchema = z.looseObject({
  walls: z.array(scoredWall),
  doors: z.array(scoredDoor).optional(),
  windows: z.array(scoredWindow).optional(),
});

export interface PlanScorePoint {
  readonly x: number;
  readonly y: number;
}

/** A plan read or an answer key: the shape `documents.readPlan` returns, with ids optional. */
export interface PlanScoreInput {
  readonly walls: readonly { readonly id?: string; readonly start: PlanScorePoint; readonly end: PlanScorePoint }[];
  readonly doors?: readonly { readonly id?: string; readonly hinge: PlanScorePoint; readonly strike: PlanScorePoint; readonly wallIndex?: number | null }[];
  readonly windows?: readonly { readonly id?: string; readonly center: PlanScorePoint; readonly wallIndex?: number | null }[];
}

export type PlanScoreAlign = "none" | "centroid" | PlanScorePoint;

export interface ScorePlanReadOptions {
  /** Farthest apart two wall centrelines may lie and still match, mm. Default 150. */
  readonly wallToleranceMm?: number;
  /** Largest difference in wall direction that still matches, degrees. Default 5. */
  readonly angleToleranceDeg?: number;
  /** Least overlap along the key wall, shared length over combined length (0 to 1). Default 0.5. */
  readonly minOverlap?: number;
  /** Farthest apart a door's or window's positions may lie and still match, mm. Default 150. */
  readonly openingToleranceMm?: number;
  /** Move the read before matching: "none" (default), "centroid" of the wall ends, or a given offset in mm. Always reported. */
  readonly align?: PlanScoreAlign;
}

export interface PlanScoreAlignment {
  readonly method: "none" | "centroid" | "given";
  /** Added to every read coordinate before matching, mm. */
  readonly offsetMm: PlanScorePoint;
}

export interface PlanScoreCounts {
  readonly keyCount: number;
  readonly readCount: number;
  readonly matched: number;
  /** matched / readCount, or null when the read has none of this class. */
  readonly precision: number | null;
  /** matched / keyCount, or null when the key has none of this class. */
  readonly recall: number | null;
  /** Harmonic mean of precision and recall, or null when either is null. */
  readonly f1: number | null;
}

export interface PlanScoreWallMatch {
  readonly readId: string;
  readonly keyId: string;
  /** Mean distance between matched ends, mm. */
  readonly endpointErrorMm: number;
  /** The farther of the two matched ends, mm. */
  readonly maxEndpointErrorMm: number;
  /** Mean distance of each midpoint from the other wall's line, mm. */
  readonly offsetMm: number;
  readonly angleDeg: number;
  /** Shared length along the key wall over combined length, 0 to 1. */
  readonly overlap: number;
}

export interface PlanScoreWalls extends PlanScoreCounts {
  /** Mean of every matched end's distance, mm, or null with no match. */
  readonly meanEndpointErrorMm: number | null;
  /** Largest matched end distance, mm, or null with no match. */
  readonly maxEndpointErrorMm: number | null;
  /** Shared wall length over the combined length of every key and read wall, 0 to 1. Unmatched walls count as not shared. */
  readonly overlapRatio: number;
  readonly matches: readonly PlanScoreWallMatch[];
  /** Key walls with no match. */
  readonly missing: readonly string[];
  /** Read walls with no match. */
  readonly extra: readonly string[];
}

export interface PlanScoreOpeningMatch {
  readonly readId: string;
  readonly keyId: string;
  readonly positionErrorMm: number;
  /** False when the key gives no host wall, so only the position was compared. */
  readonly hostChecked: boolean;
}

export interface PlanScoreOpenings extends PlanScoreCounts {
  readonly meanPositionErrorMm: number | null;
  readonly maxPositionErrorMm: number | null;
  readonly matches: readonly PlanScoreOpeningMatch[];
  readonly missing: readonly string[];
  readonly extra: readonly string[];
}

export interface PlanReadScore {
  readonly alignment: PlanScoreAlignment;
  readonly tolerances: {
    readonly wallToleranceMm: number;
    readonly angleToleranceDeg: number;
    readonly minOverlap: number;
    readonly openingToleranceMm: number;
  };
  /** How pairs were chosen, in words. */
  readonly matching: string;
  readonly walls: PlanScoreWalls;
  readonly doors: PlanScoreOpenings;
  readonly windows: PlanScoreOpenings;
}

const MATCHING = "One to one per class by optimal assignment (Hungarian method): the most pairs the gates allow, then the least total cost; ties go to list order.";

const r1 = (n: number): number => Math.round(n * 10) / 10 + 0;
const r4 = (n: number): number => Math.round(n * 10000) / 10000 + 0;

/** An element known to be there: indexes in this file come from the list's own bounds. */
function at<T>(list: ArrayLike<T>, i: number): T {
  const value = list[i];
  if (value === undefined) throw new Error(`Plan score: no item ${i} of ${list.length}.`);
  return value;
}

function fieldPath(path: readonly PropertyKey[]): string {
  return path.map((p) => (typeof p === "number" ? `[${p}]` : `.${String(p)}`)).join("");
}

/** Check a read or answer key where it comes in. Throws naming the field that is wrong. */
export function parsePlanScoreInput(value: unknown, name: string): PlanScoreInput {
  let v = value;
  if (v && typeof v === "object" && !Array.isArray(v) && !("walls" in v)) {
    if ("levels" in v) throw new Error(`${name} is a whole plan set. Score one level at a time: pass set.levels[i].plan.`);
    if ("plan" in v) v = (v as { plan: unknown }).plan;
  }
  const parsed = planScoreInputSchema.safeParse(v);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `${name}${fieldPath(issue.path)}` : name;
    throw new Error(`${where}: ${issue?.message ?? "not a plan read"}. Give walls with start and end, doors with hinge and strike, windows with center, in model mm.`);
  }
  const input = parsed.data as PlanScoreInput;
  const seen = new Set<string>();
  const checkIds = (list: readonly { id?: string }[], cls: string, prefix: string) => list.forEach((item, i) => {
    const key = item.id ?? `${prefix}${i + 1}`;
    if (seen.has(key)) throw new Error(`${name}.${cls}[${i}].id: "${key}" is used twice. Give every item its own id.`);
    seen.add(key);
  });
  checkIds(input.walls, "walls", "W");
  checkIds(input.doors ?? [], "doors", "D");
  checkIds(input.windows ?? [], "windows", "WIN");
  input.walls.forEach((w, i) => {
    if (Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y) < 1e-6) throw new Error(`${name}.walls[${i}]: start and end are the same point. Give a wall with length.`);
  });
  const hosts = (list: readonly { wallIndex?: number | null }[], cls: string) => list.forEach((o, i) => {
    if (typeof o.wallIndex === "number" && o.wallIndex >= input.walls.length)
      throw new Error(`${name}.${cls}[${i}].wallIndex: ${o.wallIndex} is past the last wall (${input.walls.length} walls). Give an index into walls, or null for none.`);
  });
  hosts(input.doors ?? [], "doors");
  hosts(input.windows ?? [], "windows");
  for (const [cls, list] of [["walls", input.walls], ["doors", input.doors ?? []], ["windows", input.windows ?? []]] as const) {
    if (list.length > MAX_PLAN_SCORE_ITEMS) throw new Error(`${name}.${cls} has ${list.length} items. Score at most ${MAX_PLAN_SCORE_ITEMS} per class: split the plan into parts.`);
  }
  return input;
}

/**
 * Minimum-cost assignment of rows to columns on a square matrix (Hungarian
 * method with row and column potentials and shortest augmenting paths).
 * Returns, for each row, the column it is assigned to.
 */
export function solveAssignment(cost: readonly (readonly number[])[]): number[] {
  const n = cost.length;
  if (n === 0) return [];
  // 1-based working arrays: rowOfCol[j] is the row holding column j (0 = none).
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(n + 1).fill(0);
  const rowOfCol = new Array<number>(n + 1).fill(0);
  const prevCol = new Array<number>(n + 1).fill(0);
  for (let row = 1; row <= n; row++) {
    rowOfCol[0] = row;
    let col0 = 0;
    const minSlack = new Array<number>(n + 1).fill(Infinity);
    const used = new Array<boolean>(n + 1).fill(false);
    do {
      used[col0] = true;
      const r = at(rowOfCol, col0);
      const costRow = at(cost, r - 1);
      const ur = at(u, r);
      let delta = Infinity;
      let nextCol = 0;
      for (let j = 1; j <= n; j++) {
        if (used[j]) continue;
        const slack = at(costRow, j - 1) - ur - at(v, j);
        if (slack < at(minSlack, j)) { minSlack[j] = slack; prevCol[j] = col0; }
        if (at(minSlack, j) < delta) { delta = at(minSlack, j); nextCol = j; }
      }
      for (let j = 0; j <= n; j++) {
        if (used[j]) {
          const held = at(rowOfCol, j);
          u[held] = at(u, held) + delta;
          v[j] = at(v, j) - delta;
        } else minSlack[j] = at(minSlack, j) - delta;
      }
      col0 = nextCol;
    } while (at(rowOfCol, col0) !== 0);
    do {
      const back = at(prevCol, col0);
      rowOfCol[col0] = at(rowOfCol, back);
      col0 = back;
    } while (col0 !== 0);
  }
  const colOfRow = new Array<number>(n).fill(-1);
  for (let j = 1; j <= n; j++) {
    const r = at(rowOfCol, j);
    if (r > 0) colOfRow[r - 1] = j - 1;
  }
  return colOfRow;
}

/**
 * One-to-one pairs between `readCount` rows and `keyCount` columns. `pairCost`
 * returns null for a pair the gates refuse. Most pairs first, then least cost.
 */
function matchOneToOne(readCount: number, keyCount: number, pairCost: (r: number, k: number) => number | null): Array<[number, number]> {
  const n = Math.max(readCount, keyCount);
  if (n === 0) return [];
  const allowed: Array<Array<number | null>> = [];
  let total = 0;
  for (let r = 0; r < readCount; r++) {
    const row: Array<number | null> = [];
    for (let k = 0; k < keyCount; k++) {
      const c = pairCost(r, k);
      row.push(c);
      if (c !== null) total += c;
    }
    allowed.push(row);
  }
  // A refused or padded cell costs more than every allowed pair together, so one more pair always wins.
  const blocked = total + 1;
  const cost = Array.from({ length: n }, (_, r) => Array.from({ length: n }, (_, k) => allowed[r]?.[k] ?? blocked));
  const pairs: Array<[number, number]> = [];
  solveAssignment(cost).forEach((k, r) => {
    if (r < readCount && k >= 0 && k < keyCount && at(allowed, r)[k] !== null) pairs.push([r, k]);
  });
  return pairs;
}

const dist = (a: PlanScorePoint, b: PlanScorePoint) => Math.hypot(a.x - b.x, a.y - b.y);

function lineDistance(p: PlanScorePoint, a: PlanScorePoint, b: PlanScorePoint): number {
  const dx = b.x - a.x, dy = b.y - a.y;
  return Math.abs(dx * (p.y - a.y) - dy * (p.x - a.x)) / Math.hypot(dx, dy);
}

interface WallGeometry {
  readonly endpointErrorMm: number;
  readonly maxEndpointErrorMm: number;
  readonly offsetMm: number;
  readonly angleDeg: number;
  readonly overlap: number;
  readonly overlapMm: number;
}

function wallGeometry(read: { start: PlanScorePoint; end: PlanScorePoint }, key: { start: PlanScorePoint; end: PlanScorePoint }): WallGeometry {
  const a = key.start, b = key.end, p = read.start, q = read.end;
  const keyLen = dist(a, b);
  const ux = (b.x - a.x) / keyLen, uy = (b.y - a.y) / keyLen;
  const rdx = q.x - p.x, rdy = q.y - p.y;
  const cos = Math.min(1, Math.abs(ux * rdx + uy * rdy) / Math.hypot(rdx, rdy));
  const angleDeg = (Math.acos(cos) * 180) / Math.PI;
  const mid = (s: PlanScorePoint, e: PlanScorePoint) => ({ x: (s.x + e.x) / 2, y: (s.y + e.y) / 2 });
  const offsetMm = (lineDistance(mid(p, q), a, b) + lineDistance(mid(a, b), p, q)) / 2;
  const tp = (p.x - a.x) * ux + (p.y - a.y) * uy, tq = (q.x - a.x) * ux + (q.y - a.y) * uy;
  const lo = Math.min(tp, tq), hi = Math.max(tp, tq);
  const overlapMm = Math.max(0, Math.min(keyLen, hi) - Math.max(0, lo));
  const union = Math.max(keyLen, hi) - Math.min(0, lo);
  const same = [dist(p, a), dist(q, b)] as const, flipped = [dist(p, b), dist(q, a)] as const;
  const [e0, e1] = same[0] + same[1] <= flipped[0] + flipped[1] ? same : flipped;
  return {
    endpointErrorMm: (e0 + e1) / 2,
    maxEndpointErrorMm: Math.max(e0, e1),
    offsetMm, angleDeg, overlapMm,
    overlap: union > 0 ? overlapMm / union : 0,
  };
}

function counts(keyCount: number, readCount: number, matched: number): PlanScoreCounts {
  const precision = readCount ? matched / readCount : null;
  const recall = keyCount ? matched / keyCount : null;
  const f1 = precision === null || recall === null ? null : precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  return {
    keyCount, readCount, matched,
    precision: precision === null ? null : r4(precision),
    recall: recall === null ? null : r4(recall),
    f1: f1 === null ? null : r4(f1),
  };
}

function positiveOption(value: number | undefined, fallback: number, name: string, max = Infinity): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > max)
    throw new Error(`${name} must be a number from 0${max === Infinity ? " up" : ` to ${max}`}.`);
  return value;
}

/** Score a plan read against an answer key in the same shape. See the module comment for the rules. */
export function scorePlanRead(readValue: unknown, keyValue: unknown, options: ScorePlanReadOptions = {}): PlanReadScore {
  const wallToleranceMm = positiveOption(options.wallToleranceMm, DEFAULT_PLAN_SCORE_WALL_TOLERANCE_MM, "wallToleranceMm");
  const angleToleranceDeg = positiveOption(options.angleToleranceDeg, DEFAULT_PLAN_SCORE_ANGLE_TOLERANCE_DEG, "angleToleranceDeg", 90);
  const minOverlap = positiveOption(options.minOverlap, DEFAULT_PLAN_SCORE_MIN_OVERLAP, "minOverlap", 1);
  const openingToleranceMm = positiveOption(options.openingToleranceMm, DEFAULT_PLAN_SCORE_OPENING_TOLERANCE_MM, "openingToleranceMm");
  const rawRead = parsePlanScoreInput(readValue, "read");
  const key = parsePlanScoreInput(keyValue, "answerKey");

  const align = options.align ?? "none";
  let alignment: PlanScoreAlignment;
  if (align === "none") alignment = { method: "none", offsetMm: { x: 0, y: 0 } };
  else if (align === "centroid") {
    if (!rawRead.walls.length || !key.walls.length) throw new Error("align \"centroid\" needs walls in both the read and the answer key.");
    const centroid = (walls: PlanScoreInput["walls"]) => {
      let x = 0, y = 0;
      for (const w of walls) { x += w.start.x + w.end.x; y += w.start.y + w.end.y; }
      return { x: x / (2 * walls.length), y: y / (2 * walls.length) };
    };
    const c0 = centroid(rawRead.walls), c1 = centroid(key.walls);
    alignment = { method: "centroid", offsetMm: { x: r1(c1.x - c0.x), y: r1(c1.y - c0.y) } };
  } else if (align && typeof align === "object" && Number.isFinite(align.x) && Number.isFinite(align.y)) {
    alignment = { method: "given", offsetMm: { x: align.x, y: align.y } };
  } else throw new Error('align must be "none", "centroid" or an offset { x, y } in mm.');

  const { x: ox, y: oy } = alignment.offsetMm;
  const move = (p: PlanScorePoint): PlanScorePoint => ({ x: p.x + ox, y: p.y + oy });
  const readWalls = rawRead.walls.map((w) => ({ ...w, start: move(w.start), end: move(w.end) }));
  const readDoors = (rawRead.doors ?? []).map((d) => ({ ...d, at: move({ x: (d.hinge.x + d.strike.x) / 2, y: (d.hinge.y + d.strike.y) / 2 }) }));
  const readWindows = (rawRead.windows ?? []).map((w) => ({ ...w, at: move(w.center) }));
  const keyDoors = (key.doors ?? []).map((d) => ({ ...d, at: { x: (d.hinge.x + d.strike.x) / 2, y: (d.hinge.y + d.strike.y) / 2 } }));
  const keyWindows = (key.windows ?? []).map((w) => ({ ...w, at: w.center }));
  const readId = (list: readonly { id?: string }[], i: number, prefix: string) => list[i]?.id ?? `${prefix}${i + 1}`;

  // Walls.
  const geometry = new Map<string, WallGeometry>();
  const wallPairs = matchOneToOne(readWalls.length, key.walls.length, (r, k) => {
    const g = wallGeometry(at(readWalls, r), at(key.walls, k));
    if (g.offsetMm > wallToleranceMm || g.angleDeg > angleToleranceDeg || g.overlap < minOverlap) return null;
    geometry.set(`${r}:${k}`, g);
    return g.endpointErrorMm;
  });
  const keyOfReadWall = new Map<number, number>(wallPairs);
  const endDistances: number[] = [];
  let sharedMm = 0;
  const wallMatches = wallPairs.map(([r, k]) => {
    const g = geometry.get(`${r}:${k}`);
    if (!g) throw new Error(`Plan score: no geometry for pair ${r}:${k}.`);
    const w = at(readWalls, r), kw = at(key.walls, k);
    const same = dist(w.start, kw.start) + dist(w.end, kw.end) <= dist(w.start, kw.end) + dist(w.end, kw.start);
    endDistances.push(...(same ? [dist(w.start, kw.start), dist(w.end, kw.end)] : [dist(w.start, kw.end), dist(w.end, kw.start)]));
    sharedMm += g.overlapMm;
    return {
      readId: readId(readWalls, r, "W"), keyId: readId(key.walls, k, "W"),
      endpointErrorMm: r1(g.endpointErrorMm), maxEndpointErrorMm: r1(g.maxEndpointErrorMm),
      offsetMm: r1(g.offsetMm), angleDeg: r1(g.angleDeg), overlap: r4(g.overlap),
    };
  });
  const totalMm = readWalls.reduce((s, w) => s + dist(w.start, w.end), 0) + key.walls.reduce((s, w) => s + dist(w.start, w.end), 0);
  const matchedKeyWalls = new Set(wallPairs.map(([, k]) => k));
  const matchedReadWalls = new Set(wallPairs.map(([r]) => r));
  const walls: PlanScoreWalls = {
    ...counts(key.walls.length, readWalls.length, wallPairs.length),
    meanEndpointErrorMm: endDistances.length ? r1(endDistances.reduce((s, d) => s + d, 0) / endDistances.length) : null,
    maxEndpointErrorMm: endDistances.length ? r1(Math.max(...endDistances)) : null,
    overlapRatio: totalMm - sharedMm > 0 ? r4(sharedMm / (totalMm - sharedMm)) : 0,
    matches: wallMatches,
    missing: key.walls.map((_, k) => k).filter((k) => !matchedKeyWalls.has(k)).map((k) => readId(key.walls, k, "W")),
    extra: readWalls.map((_, r) => r).filter((r) => !matchedReadWalls.has(r)).map((r) => readId(readWalls, r, "W")),
  };

  // Doors and windows: position, and a host that agrees with the wall matching.
  type Opening = { id?: string; at: PlanScorePoint; wallIndex?: number | null };
  const scoreOpenings = (reads: readonly Opening[], keys: readonly Opening[], prefix: string): PlanScoreOpenings => {
    const hostAgrees = (r: Opening, k: Opening): boolean => {
      if (k.wallIndex === undefined) return true;
      const rh = r.wallIndex ?? null, kh = k.wallIndex;
      if (rh === null || kh === null) return rh === kh;
      return keyOfReadWall.get(rh) === kh;
    };
    const pairs = matchOneToOne(reads.length, keys.length, (r, k) => {
      const d = dist(at(reads, r).at, at(keys, k).at);
      return d <= openingToleranceMm && hostAgrees(at(reads, r), at(keys, k)) ? d : null;
    });
    const errors = pairs.map(([r, k]) => dist(at(reads, r).at, at(keys, k).at));
    const mk = new Set(pairs.map(([, k]) => k)), mr = new Set(pairs.map(([r]) => r));
    return {
      ...counts(keys.length, reads.length, pairs.length),
      meanPositionErrorMm: errors.length ? r1(errors.reduce((s, d) => s + d, 0) / errors.length) : null,
      maxPositionErrorMm: errors.length ? r1(Math.max(...errors)) : null,
      matches: pairs.map(([r, k], i) => ({
        readId: readId(reads, r, prefix), keyId: readId(keys, k, prefix),
        positionErrorMm: r1(at(errors, i)), hostChecked: at(keys, k).wallIndex !== undefined,
      })),
      missing: keys.map((_, k) => k).filter((k) => !mk.has(k)).map((k) => readId(keys, k, prefix)),
      extra: reads.map((_, r) => r).filter((r) => !mr.has(r)).map((r) => readId(reads, r, prefix)),
    };
  };

  return {
    alignment,
    tolerances: { wallToleranceMm, angleToleranceDeg, minOverlap, openingToleranceMm },
    matching: MATCHING,
    walls,
    doors: scoreOpenings(readDoors, keyDoors, "D"),
    windows: scoreOpenings(readWindows, keyWindows, "WIN"),
  };
}
