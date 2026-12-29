// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "../types";
import type { UnderlayVectorData } from "./types";
import { resolveUnderlayFrame, underlayPointToModel3d } from "./underlay-plane";
import { readVectorMarkChain, reviewVectorMarks, type VectorMarkFit, type VectorMarkTransform } from "./underlay-vector-marks";

/**
 * Find every copy of a chosen mark on a linked vector PDF page, or in a region of it (#2356, after the single
 * mark review). Read only: it counts and places nothing, it says where the copies are so a script can.
 *
 * A candidate is a run of segments on the exemplar's layer that join end to end with nothing else touching
 * them, and with as many segments as the exemplar. Each one is compared with `reviewVectorMarks`, so the search
 * is exactly as strict as the single review: stored coordinates, no snapping, and a turned, scaled or mirrored
 * copy counts only when the script allows that transform. A copy whose outline touches other linework (a
 * symbol drawn onto a wall line, a leader ending at a corner or part way along an edge) is not a separate
 * mark, so it is counted under `otherShapes`, never guessed.
 */

export interface VectorMarkRegion {
  /** Page points, PDF y up, as stored on the underlay. */
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface VectorMarkSearchSpec {
  readonly underlayId: string;
  /** Indexes into the underlay's `vectors.segments`, 2 to 16, joined end to end on one layer. */
  readonly exemplar: readonly number[];
  /** Transforms that still count as a match. Moving the mark always does. Default none. */
  readonly allow?: readonly VectorMarkTransform[];
  /** Search only marks lying wholly inside this box. Default the whole page. */
  readonly region?: VectorMarkRegion;
}

export interface VectorMarkCopy extends VectorMarkFit {
  /** The copy's segment indexes, ascending. */
  readonly segments: readonly number[];
  /** Centre of the copy's bounding box, in page points. */
  readonly at: { readonly x: number; readonly y: number };
  readonly bounds: VectorMarkRegion;
  /** The same centre in model millimetres, when the drawing is calibrated and its host can be read. */
  readonly modelAt?: { readonly x: number; readonly y: number; readonly z: number };
  readonly reason: string;
}

export type VectorMarkSearch =
  | {
    readonly status: "searched";
    readonly reason: string;
    /** The exemplar's layer name; only that layer is searched. */
    readonly layer: string;
    readonly corners: number;
    readonly closed: boolean;
    /** Copies that count, in reading order: top of the page first, then left to right. */
    readonly copies: readonly VectorMarkCopy[];
    /** Copies through a transform the script did not allow. They do not count. */
    readonly needsOptIn: readonly VectorMarkCopy[];
    /** Runs with the exemplar's segment count that were compared. */
    readonly checked: number;
    /** Compared runs that are not copies. */
    readonly notCopies: number;
    /** Runs with a different segment count, including marks joined to other linework. */
    readonly otherShapes: number;
    /** Runs left out because they cross the region's edge. */
    readonly crossingRegion: number;
    /** True when more than MAX_VECTOR_MARK_COPIES were found and the lists stop there. */
    readonly truncated: boolean;
    /** Why `modelAt` is missing, when it is. */
    readonly modelNote?: string;
  }
  | { readonly status: "unavailable"; readonly reason: string };

export const MAX_VECTOR_MARK_COPIES = 1000;

const unavailable = (reason: string): VectorMarkSearch => ({ status: "unavailable", reason });

function regionProblem(r: VectorMarkRegion | undefined): string | null {
  if (!r) return null;
  const v = [r.minX, r.minY, r.maxX, r.maxY];
  if (!v.every((n) => typeof n === "number" && Number.isFinite(n))) return "The region needs finite minX, minY, maxX and maxY in page points.";
  if (!(r.maxX > r.minX && r.maxY > r.minY)) return "The region is empty: maxX and maxY must be larger than minX and minY.";
  return null;
}

/** Runs of segments on one layer that share endpoints, by exact stored coordinates. */
function runsOnLayer(vectors: UnderlayVectorData, layer: number): number[][] {
  const parent = new Map<number, number>();
  const find = (i: number): number => {
    let r = i;
    while (parent.get(r) !== r) r = parent.get(r) ?? r;
    let c = i;
    while (c !== r) { const n = parent.get(c) ?? r; parent.set(c, r); c = n; }
    return r;
  };
  const firstAt = new Map<string, number>();
  vectors.segments.forEach((seg, i) => {
    if (seg[4] !== layer) return;
    parent.set(i, i);
    for (const k of [`${seg[0]},${seg[1]}`, `${seg[2]},${seg[3]}`]) {
      const other = firstAt.get(k);
      if (other === undefined) firstAt.set(k, i);
      else parent.set(find(i), find(other));
    }
  });
  const groups = new Map<number, number[]>();
  for (const i of parent.keys()) {
    const r = find(i);
    const g = groups.get(r);
    if (g) g.push(i); else groups.set(r, [i]);
  }
  return [...groups.values()].map((g) => g.sort((a, b) => a - b));
}

/** How close, in page points, an endpoint must sit to a segment to touch it part way along. */
const TOUCH_PT = 1e-3;

/** Does point (px, py) lie on segment s strictly between its ends? */
function onInterior(px: number, py: number, s: readonly number[]): boolean {
  const [x1, y1, x2, y2] = s as [number, number, number, number];
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 0)) return false;
  const t = ((px - x1) * dx + (py - y1) * dy) / len2;
  const len = Math.sqrt(len2);
  if (t * len <= TOUCH_PT || (1 - t) * len <= TOUCH_PT) return false;
  return Math.abs((px - x1) * dy - (py - y1) * dx) / len <= TOUCH_PT;
}

/**
 * True when another segment on the layer touches the run part way along one of its segments, or the run lands
 * part way along another segment: a leader ending mid edge, or a corner drawn onto a wall line. Shared
 * endpoints already join runs, so only these contacts are left to find.
 */
function touchedMidway(vectors: UnderlayVectorData, layer: number, run: readonly number[], b: VectorMarkRegion): boolean {
  const own = new Set(run);
  const near = (x: number, y: number) => x >= b.minX - TOUCH_PT && x <= b.maxX + TOUCH_PT && y >= b.minY - TOUCH_PT && y <= b.maxY + TOUCH_PT;
  return vectors.segments.some((o, j) => {
    if (o[4] !== layer || own.has(j)) return false;
    if (Math.max(o[0], o[2]) < b.minX - TOUCH_PT || Math.min(o[0], o[2]) > b.maxX + TOUCH_PT
      || Math.max(o[1], o[3]) < b.minY - TOUCH_PT || Math.min(o[1], o[3]) > b.maxY + TOUCH_PT) return false;
    for (const i of run) {
      const s = vectors.segments[i];
      if (!s) continue;
      if ((near(o[0], o[1]) && onInterior(o[0], o[1], s)) || (near(o[2], o[3]) && onInterior(o[2], o[3], s))) return true;
      if (onInterior(s[0], s[1], o) || onInterior(s[2], s[3], o)) return true;
    }
    return false;
  });
}

function boundsOf(vectors: UnderlayVectorData, run: readonly number[]): VectorMarkRegion {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const i of run) {
    const s = vectors.segments[i];
    if (!s) continue;
    minX = Math.min(minX, s[0], s[2]); maxX = Math.max(maxX, s[0], s[2]);
    minY = Math.min(minY, s[1], s[3]); maxY = Math.max(maxY, s[1], s[3]);
  }
  return { minX, minY, maxX, maxY };
}

const inside = (b: VectorMarkRegion, r: VectorMarkRegion) => b.minX >= r.minX && b.maxX <= r.maxX && b.minY >= r.minY && b.maxY <= r.maxY;
const overlaps = (b: VectorMarkRegion, r: VectorMarkRegion) => b.minX <= r.maxX && b.maxX >= r.minX && b.minY <= r.maxY && b.maxY >= r.minY;
/** Page centre to the nearest ten-thousandth of a point, so a centre reads back the way it was drawn. */
const centre = (a: number, b: number) => Math.round(((a + b) / 2) * 10000) / 10000;

type Position = (p: { readonly x: number; readonly y: number }) => { readonly x: number; readonly y: number; readonly z: number } | undefined;

/** Search a PDF page's stored vectors for copies of the exemplar. `toModel` adds model positions when given. */
export function findVectorMarks(
  vectors: UnderlayVectorData,
  spec: Omit<VectorMarkSearchSpec, "underlayId">,
  toModel?: Position,
): VectorMarkSearch {
  const bad = regionProblem(spec.region);
  if (bad) return unavailable(bad);
  const exemplarSet = new Set(spec.exemplar);
  const exemplar = readVectorMarkChain(vectors, spec.exemplar, "exemplar");
  if (!exemplar.ok) return unavailable(exemplar.reason);
  const layer = exemplar.layer;
  const n = spec.exemplar.length;
  const region = spec.region;
  const copies: VectorMarkCopy[] = [];
  const needsOptIn: VectorMarkCopy[] = [];
  let checked = 0, notCopies = 0, otherShapes = 0, crossingRegion = 0, truncated = false;
  for (const run of runsOnLayer(vectors, layer)) {
    if (run.some((i) => exemplarSet.has(i))) continue;
    const bounds = boundsOf(vectors, run);
    if (region && !inside(bounds, region)) {
      if (overlaps(bounds, region)) crossingRegion++;
      continue;
    }
    if (run.length !== n || touchedMidway(vectors, layer, run, bounds)) { otherShapes++; continue; }
    checked++;
    const r = reviewVectorMarks(vectors, { exemplar: spec.exemplar, candidate: run, ...(spec.allow ? { allow: spec.allow } : {}) });
    if (r.status !== "match" && r.status !== "needs_opt_in") { notCopies++; continue; }
    const list = r.status === "match" ? copies : needsOptIn;
    if (copies.length + needsOptIn.length >= MAX_VECTOR_MARK_COPIES) { truncated = true; continue; }
    const at = { x: centre(bounds.minX, bounds.maxX), y: centre(bounds.minY, bounds.maxY) };
    const { status: _s, ...fit } = r;
    const modelAt = toModel?.(at);
    list.push({ ...fit, segments: run, at, bounds, ...(modelAt ? { modelAt } : {}) });
  }
  const order = (a: VectorMarkCopy, b: VectorMarkCopy) => b.at.y - a.at.y || a.at.x - b.at.x;
  copies.sort(order); needsOptIn.sort(order);
  const where = region ? "in the region" : "on the page";
  const optIn = needsOptIn.length ? `; ${needsOptIn.length} more count only with an opt-in` : "";
  return {
    status: "searched",
    reason: `${copies.length} ${copies.length === 1 ? "copy" : "copies"} of the exemplar ${where}${optIn}.`,
    layer: vectors.layers[layer]?.name ?? String(layer),
    corners: exemplar.chain.points.length, closed: exemplar.chain.closed,
    copies, needsOptIn, checked, notCopies, otherShapes, crossingRegion, truncated,
  };
}

/** Search a linked PDF page for every copy of the exemplar. Model positions come with a calibrated, hosted drawing. */
export function findUnderlayVectorMarks(model: Pick<ModelState, "elements">, spec: VectorMarkSearchSpec): VectorMarkSearch {
  const el = model.elements[spec.underlayId];
  if (!el || el.kind !== "drawing_underlay") return unavailable(`"${spec.underlayId}" is not a linked drawing.`);
  if (el.source.format === "image") return unavailable("The linked drawing is an image. Raster content is not read.");
  if (el.source.format !== "pdf") return unavailable("Only linked PDF pages are searched. This drawing is " + el.source.format.toUpperCase() + ".");
  if (!el.vectors?.segments.length) return unavailable("This PDF page has no stored vector segments. It may be a scan.");
  const cal = el.calibration;
  // resolveUnderlayFrame falls back to elevation 0 for a level it can't see; a position must fail closed instead.
  const placement = el.placement ?? { kind: "level" as const, levelId: el.levelId };
  const levelSeen = (id: string | undefined) => !id || model.elements[id]?.kind === "level";
  const plane = placement.kind === "reference_plane" ? model.elements[placement.referencePlaneId] : undefined;
  // A plane without its own base elevation takes its level's, so that level must be read too.
  const hostSeen = placement.kind === "level" ? model.elements[placement.levelId]?.kind === "level"
    : placement.kind === "reference_plane"
      ? plane?.kind === "reference_plane" && (placement.baseElevationMm !== undefined || levelSeen(plane.levelId))
      : true;
  const frame = cal && hostSeen ? resolveUnderlayFrame(model.elements, el) : null;
  const toModel: Position | undefined = cal && frame ? (p) => underlayPointToModel3d(frame, cal, p) : undefined;
  const found = findVectorMarks(el.vectors, spec, toModel);
  if (found.status !== "searched" || toModel) return found;
  return { ...found, modelNote: cal ? "The drawing's host level, plane or view wasn't read, so only page positions are given. Read the levels (reads.levels) for model positions." : "The drawing isn't calibrated, so only page positions are given." };
}
