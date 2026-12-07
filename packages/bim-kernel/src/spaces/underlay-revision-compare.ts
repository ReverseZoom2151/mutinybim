import { fineLengthText, unitSystemOf, type UnitSystem } from "../display-units";
import type { RunPoint } from "../routing/types";
import type { ElementId, ModelState } from "../types";
import { isCalibrated } from "./space-geometry";
import type { DrawingUnderlay } from "./types";
import { resolveUnderlayFrame, underlayPointToModel3d, type ResolvedUnderlayFrame } from "./underlay-plane";

/**
 * Compare two revisions of a linked CAD or vector PDF underlay line by line in
 * model space, and cross-check a CAD file against its matching PDF sheet:
 * a change in one that the other does not show is called out.
 *
 * Read-only. Uses each underlay's own placement and calibration, so the two
 * revisions may come from different files with different origins or scales.
 */

export interface UnderlayRevisionCompareOptions {
  /** Endpoints closer than this (mm) are the same line. Default 5 mm. */
  readonly toleranceMm?: number;
  /** Compare only these layer names (case-insensitive). Default: every layer, shown or hidden. */
  readonly layers?: readonly string[];
  /** Most changes listed in `changes` (counts are always complete). Default 200. */
  readonly maxListed?: number;
}

export interface DrawingPairCompareOptions extends UnderlayRevisionCompareOptions {
  /** How far apart (mm) a CAD change and a sheet change may be and still count as the same change. Default 50 mm. */
  readonly pairToleranceMm?: number;
}

export type UnderlayLineChangeKind = "added" | "removed" | "layer_changed";

export interface UnderlayLineChange {
  readonly kind: UnderlayLineChangeKind;
  /** Layer in the later revision (added, layer_changed) or the earlier one (removed). */
  readonly layer: string;
  /** Layer in the earlier revision, for `layer_changed`. */
  readonly previousLayer?: string;
  /** Line ends in model millimetres. */
  readonly a: RunPoint;
  readonly b: RunPoint;
  readonly lengthMm: number;
}

export interface UnderlayRevisionComparison {
  readonly beforeId: ElementId;
  readonly afterId: ElementId;
  readonly beforeName: string;
  readonly afterName: string;
  readonly toleranceMm: number;
  readonly beforeLineCount: number;
  readonly afterLineCount: number;
  readonly unchangedCount: number;
  readonly addedCount: number;
  readonly removedCount: number;
  readonly layerChangedCount: number;
  /** Sorted by kind, then layer, then position. Capped at `maxListed`. */
  readonly changes: readonly UnderlayLineChange[];
  readonly truncated: boolean;
  /** Layers with at least one change, sorted. */
  readonly changedLayers: readonly string[];
  /** Box around every change, in model millimetres; null when nothing changed. */
  readonly changedBounds: { readonly min: RunPoint; readonly max: RunPoint } | null;
  readonly summary: string;
}

export interface DrawingPairRevisionComparison {
  readonly cad: UnderlayRevisionComparison;
  readonly sheet: UnderlayRevisionComparison;
  readonly pairToleranceMm: number;
  /** Added or removed CAD lines that the sheet also shows as added or removed nearby. */
  readonly agreedCount: number;
  /** Added or removed CAD lines with no matching change on the sheet. */
  readonly cadOnlyCount: number;
  readonly cadOnly: readonly UnderlayLineChange[];
  /** Added or removed sheet lines with no matching change in the CAD file. */
  readonly sheetOnlyCount: number;
  readonly sheetOnly: readonly UnderlayLineChange[];
  readonly summary: string;
}

interface Line {
  readonly a: RunPoint;
  readonly b: RunPoint;
  readonly layer: string;
}

const DEFAULT_TOLERANCE_MM = 5;
const DEFAULT_PAIR_TOLERANCE_MM = 50;
const DEFAULT_MAX_LISTED = 200;

function underlayOf(model: ModelState, id: ElementId): DrawingUnderlay {
  const raw = model.elements[id];
  if (!raw || raw.kind !== "drawing_underlay") throw new Error(`Underlay "${id}" was not found in the model.`);
  if (!isCalibrated(raw)) throw new Error(`${raw.source.name} is not calibrated yet. Calibrate it before comparing revisions.`);
  if (!raw.vectors) throw new Error(`${raw.source.name} has no vector linework. Link a DWG, DXF, or vector PDF to compare revisions.`);
  return raw;
}

function frameOf(model: ModelState, u: DrawingUnderlay): ResolvedUnderlayFrame {
  const frame = resolveUnderlayFrame(model.elements, u);
  if (!frame) throw new Error(`${u.source.name}'s host plane could not be found. Re-host it before comparing revisions.`);
  return frame;
}

/** Every line of the underlay in model space, hidden or not: a revision compare looks at the whole file. */
function linesOf(u: DrawingUnderlay, frame: ResolvedUnderlayFrame, layers: ReadonlySet<string> | null): Line[] {
  const cal = u.calibration!;
  const vectors = u.vectors!;
  const layerName = (i: number) => vectors.layers[i]?.name ?? "0";
  const keep = (name: string) => !layers || layers.has(name.toLowerCase());
  const out: Line[] = [];
  for (const s of vectors.segments) {
    const layer = layerName(s[4]);
    if (!keep(layer)) continue;
    out.push({ a: underlayPointToModel3d(frame, cal, { x: s[0], y: s[1] }), b: underlayPointToModel3d(frame, cal, { x: s[2], y: s[3] }), layer });
  }
  for (const s of vectors.segments3d ?? []) {
    const layer = layerName(s[6]);
    if (!keep(layer)) continue;
    out.push({ a: underlayPointToModel3d(frame, cal, { x: s[0], y: s[1] }, s[2]), b: underlayPointToModel3d(frame, cal, { x: s[3], y: s[4] }, s[5]), layer });
  }
  return out;
}

const dist = (p: RunPoint, q: RunPoint) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
const mid = (l: Line): RunPoint => ({ x: (l.a.x + l.b.x) / 2, y: (l.a.y + l.b.y) / 2, z: (l.a.z + l.b.z) / 2 });

function sameEnds(p: Line, q: Line, tol: number): boolean {
  return (dist(p.a, q.a) <= tol && dist(p.b, q.b) <= tol) || (dist(p.a, q.b) <= tol && dist(p.b, q.a) <= tol);
}

function cellKey(p: RunPoint, size: number): string {
  return `${Math.floor(p.x / size)},${Math.floor(p.y / size)},${Math.floor(p.z / size)}`;
}

function* neighbourKeys(p: RunPoint, size: number): Generator<string> {
  const cx = Math.floor(p.x / size);
  const cy = Math.floor(p.y / size);
  const cz = Math.floor(p.z / size);
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) yield `${cx + dx},${cy + dy},${cz + dz}`;
}

function samePlane(a: ResolvedUnderlayFrame, b: ResolvedUnderlayFrame, tol: number): boolean {
  const n = a.normal;
  const parallel = Math.abs(n.x * b.normal.x + n.y * b.normal.y + n.z * b.normal.z) > 0.9999;
  const offset = (b.origin.x - a.origin.x) * n.x + (b.origin.y - a.origin.y) * n.y + (b.origin.z - a.origin.z) * n.z;
  return parallel && Math.abs(offset) <= Math.max(tol, 1);
}

function changeOf(kind: UnderlayLineChangeKind, l: Line, previousLayer?: string): UnderlayLineChange {
  return { kind, layer: l.layer, ...(previousLayer !== undefined ? { previousLayer } : {}), a: l.a, b: l.b, lengthMm: dist(l.a, l.b) };
}

const KIND_ORDER: Record<UnderlayLineChangeKind, number> = { added: 0, removed: 1, layer_changed: 2 };

function byPlace(x: UnderlayLineChange, y: UnderlayLineChange): number {
  return KIND_ORDER[x.kind] - KIND_ORDER[y.kind] || (x.layer < y.layer ? -1 : x.layer > y.layer ? 1 : 0) || x.a.x - y.a.x || x.a.y - y.a.y || x.a.z - y.a.z || x.b.x - y.b.x || x.b.y - y.b.y;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function boundsOf(changes: readonly UnderlayLineChange[]): UnderlayRevisionComparison["changedBounds"] {
  if (changes.length === 0) return null;
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (const c of changes) for (const p of [c.a, c.b]) {
    min.x = Math.min(min.x, p.x); min.y = Math.min(min.y, p.y); min.z = Math.min(min.z, p.z);
    max.x = Math.max(max.x, p.x); max.y = Math.max(max.y, p.y); max.z = Math.max(max.z, p.z);
  }
  return { min, max };
}

interface Diff {
  readonly comparison: UnderlayRevisionComparison;
  /** Every change, uncapped, for the pair cross-check. */
  readonly all: readonly UnderlayLineChange[];
}

function diffUnderlays(model: ModelState, beforeId: ElementId, afterId: ElementId, opts: UnderlayRevisionCompareOptions, units: UnitSystem): Diff {
  if (beforeId === afterId) throw new Error("Pick two different underlays: the earlier revision and the later one.");
  const tol = opts.toleranceMm ?? DEFAULT_TOLERANCE_MM;
  if (!(Number.isFinite(tol) && tol > 0)) throw new Error("The comparison tolerance must be a positive length.");
  const maxListed = Math.max(0, Math.floor(opts.maxListed ?? DEFAULT_MAX_LISTED));
  const before = underlayOf(model, beforeId);
  const after = underlayOf(model, afterId);
  const beforeFrame = frameOf(model, before);
  const afterFrame = frameOf(model, after);
  if (!samePlane(beforeFrame, afterFrame, tol)) {
    throw new Error(`${before.source.name} and ${after.source.name} are not on the same plane. Host both revisions on the same level or plane before comparing them.`);
  }
  const layers = opts.layers?.length ? new Set(opts.layers.map((n) => n.toLowerCase())) : null;
  const oldLines = linesOf(before, beforeFrame, layers);
  const newLines = linesOf(after, afterFrame, layers);

  // Bucket the later revision by line midpoint. Matching ends within `tol` keeps midpoints within `tol`, so the 27 neighbouring cells cover every candidate.
  const cell = tol;
  const buckets = new Map<string, number[]>();
  newLines.forEach((l, i) => {
    const key = cellKey(mid(l), cell);
    const list = buckets.get(key);
    if (list) list.push(i);
    else buckets.set(key, [i]);
  });
  const used = new Uint8Array(newLines.length);
  const changes: UnderlayLineChange[] = [];
  let unchanged = 0;
  for (const old of oldLines) {
    let sameLayer = -1;
    let otherLayer = -1;
    for (const key of neighbourKeys(mid(old), cell)) {
      for (const i of buckets.get(key) ?? []) {
        if (used[i] || !sameEnds(old, newLines[i]!, tol)) continue;
        if (newLines[i]!.layer === old.layer) { sameLayer = i; break; }
        if (otherLayer < 0) otherLayer = i;
      }
      if (sameLayer >= 0) break;
    }
    const hit = sameLayer >= 0 ? sameLayer : otherLayer;
    if (hit < 0) { changes.push(changeOf("removed", old)); continue; }
    used[hit] = 1;
    if (sameLayer >= 0) unchanged++;
    else changes.push(changeOf("layer_changed", newLines[hit]!, old.layer));
  }
  newLines.forEach((l, i) => { if (!used[i]) changes.push(changeOf("added", l)); });
  changes.sort(byPlace);

  const count = (k: UnderlayLineChangeKind) => changes.filter((c) => c.kind === k).length;
  const addedCount = count("added");
  const removedCount = count("removed");
  const layerChangedCount = count("layer_changed");
  const names = `${before.source.name} → ${after.source.name}`;
  const summary = changes.length === 0
    ? `${names}: no line changed (${plural(unchanged, "line")} match within ${fineLengthText(tol, units)}).`
    : `${names}: ${plural(addedCount, "line")} added, ${removedCount} removed, ${layerChangedCount} moved to another layer, ${unchanged} unchanged. Review the listed changes before replacing the earlier revision.`;
  const comparison: UnderlayRevisionComparison = {
    beforeId: before.id,
    afterId: after.id,
    beforeName: before.source.name,
    afterName: after.source.name,
    toleranceMm: tol,
    beforeLineCount: oldLines.length,
    afterLineCount: newLines.length,
    unchangedCount: unchanged,
    addedCount,
    removedCount,
    layerChangedCount,
    changes: changes.slice(0, maxListed),
    truncated: changes.length > maxListed,
    changedLayers: [...new Set(changes.flatMap((c) => (c.previousLayer !== undefined ? [c.layer, c.previousLayer] : [c.layer])))].sort(),
    changedBounds: boundsOf(changes),
    summary,
  };
  return { comparison, all: changes };
}

/** Compare an earlier and a later revision of one linked CAD or vector PDF underlay, line by line in model space. */
export function compareUnderlayRevisions(model: ModelState, beforeId: ElementId, afterId: ElementId, opts: UnderlayRevisionCompareOptions = {}): UnderlayRevisionComparison {
  return diffUnderlays(model, beforeId, afterId, opts, unitSystemOf(model)).comparison;
}

function pointToSegment(p: RunPoint, a: RunPoint, b: RunPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const len2 = dx * dx + dy * dy + dz * dz;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy + (p.z - a.z) * dz) / len2)) : 0;
  return dist(p, { x: a.x + dx * t, y: a.y + dy * t, z: a.z + dz * t });
}

const SIN_PARALLEL = Math.sin((5 * Math.PI) / 180);

/**
 * The same drawn line: parallel within 5°, and the middle of one lies within
 * `tol` of the other. A sheet often draws one CAD line as several pieces; a
 * new line that only touches a changed one is not the same line.
 */
function near(p: UnderlayLineChange, q: UnderlayLineChange, tol: number): boolean {
  if (p.lengthMm > 0 && q.lengthMm > 0) {
    const u = { x: (p.b.x - p.a.x) / p.lengthMm, y: (p.b.y - p.a.y) / p.lengthMm, z: (p.b.z - p.a.z) / p.lengthMm };
    const v = { x: (q.b.x - q.a.x) / q.lengthMm, y: (q.b.y - q.a.y) / q.lengthMm, z: (q.b.z - q.a.z) / q.lengthMm };
    if (Math.hypot(u.y * v.z - u.z * v.y, u.z * v.x - u.x * v.z, u.x * v.y - u.y * v.x) > SIN_PARALLEL) return false;
  }
  const pm = { x: (p.a.x + p.b.x) / 2, y: (p.a.y + p.b.y) / 2, z: (p.a.z + p.b.z) / 2 };
  const qm = { x: (q.a.x + q.b.x) / 2, y: (q.a.y + q.b.y) / 2, z: (q.a.z + q.b.z) / 2 };
  return pointToSegment(pm, q.a, q.b) <= tol || pointToSegment(qm, p.a, p.b) <= tol;
}

/** Cells a line passes through, sampled at half a cell. */
function cellsAlong(c: UnderlayLineChange, size: number): Set<string> {
  const steps = Math.min(4096, Math.ceil(c.lengthMm / (size / 2)));
  const keys = new Set<string>();
  for (let i = 0; i <= steps; i++) {
    const t = steps === 0 ? 0 : i / steps;
    keys.add(cellKey({ x: c.a.x + (c.b.x - c.a.x) * t, y: c.a.y + (c.b.y - c.a.y) * t, z: c.a.z + (c.b.z - c.a.z) * t }, size));
  }
  return keys;
}

/** For each change in `from`, whether some change of the same kind in `to` lies near it. */
function matchedNear(from: readonly UnderlayLineChange[], to: readonly UnderlayLineChange[], tol: number): boolean[] {
  if (from.length === 0 || to.length === 0) return from.map(() => false);
  let extent = 0;
  for (const c of [...from, ...to]) extent = Math.max(extent, Math.abs(c.a.x), Math.abs(c.a.y), Math.abs(c.a.z), Math.abs(c.b.x), Math.abs(c.b.y), Math.abs(c.b.z));
  const size = Math.max(tol, extent / 512, 1e-3);
  const grid = new Map<string, number[]>();
  to.forEach((c, i) => {
    for (const key of cellsAlong(c, size)) {
      const list = grid.get(key);
      if (list) list.push(i);
      else grid.set(key, [i]);
    }
  });
  return from.map((c) => {
    const seen = new Set<number>();
    for (const key of cellsAlong(c, size)) {
      const [x, y, z] = key.split(",").map(Number) as [number, number, number];
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (const i of grid.get(`${x + dx},${y + dy},${z + dz}`) ?? []) {
          if (seen.has(i)) continue;
          seen.add(i);
          const other = to[i]!;
          if (other.kind === c.kind && near(c, other, tol)) return true;
        }
      }
    }
    return false;
  });
}

/**
 * Compare two revisions of a drawing that comes as a CAD file and its matching
 * PDF sheet. Each format is compared with its own earlier revision, then the
 * two sets of changes are checked against each other: a CAD change missing
 * from the sheet (or a sheet change missing from the CAD) usually means one of
 * the pair was not reissued.
 */
export function compareDrawingPairRevisions(
  model: ModelState,
  pair: { readonly before: { readonly cad: ElementId; readonly sheet: ElementId }; readonly after: { readonly cad: ElementId; readonly sheet: ElementId } },
  opts: DrawingPairCompareOptions = {},
): DrawingPairRevisionComparison {
  const units = unitSystemOf(model);
  const pairTol = opts.pairToleranceMm ?? DEFAULT_PAIR_TOLERANCE_MM;
  if (!(Number.isFinite(pairTol) && pairTol > 0)) throw new Error("The CAD-to-sheet tolerance must be a positive length.");
  const ids = [pair.before.cad, pair.before.sheet, pair.after.cad, pair.after.sheet];
  if (new Set(ids).size !== ids.length) throw new Error("Pick four different underlays: the earlier CAD and sheet, and the later CAD and sheet.");
  for (const [id, want] of [[pair.before.cad, "cad"], [pair.after.cad, "cad"], [pair.before.sheet, "pdf"], [pair.after.sheet, "pdf"]] as const) {
    const u = model.elements[id];
    if (u?.kind !== "drawing_underlay") continue;
    const isCad = u.source.format === "dxf" || u.source.format === "dwg";
    if (want === "cad" ? !isCad : u.source.format !== "pdf") {
      throw new Error(`${u.source.name} is a ${u.source.format.toUpperCase()} file. Pair each DWG or DXF file with its PDF sheet: the CAD file on the CAD side, the PDF on the sheet side.`);
    }
  }
  const cad = diffUnderlays(model, pair.before.cad, pair.after.cad, opts, units);
  const sheet = diffUnderlays(model, pair.before.sheet, pair.after.sheet, opts, units);
  // A layer change in the CAD file rarely shows on paper, so only added and removed lines are cross-checked.
  const cadMoves = cad.all.filter((c) => c.kind !== "layer_changed");
  const sheetMoves = sheet.all.filter((c) => c.kind !== "layer_changed");
  const cadSeen = matchedNear(cadMoves, sheetMoves, pairTol);
  const sheetSeen = matchedNear(sheetMoves, cadMoves, pairTol);
  const cadOnly = cadMoves.filter((_, i) => !cadSeen[i]);
  const sheetOnly = sheetMoves.filter((_, i) => !sheetSeen[i]);
  const maxListed = Math.max(0, Math.floor(opts.maxListed ?? DEFAULT_MAX_LISTED));
  const agreedCount = cadMoves.length - cadOnly.length;
  const within = fineLengthText(pairTol, units);
  const summary = cadOnly.length === 0 && sheetOnly.length === 0
    ? cadMoves.length === 0
      ? `Neither ${cad.comparison.afterName} nor ${sheet.comparison.afterName} adds or removes a line.`
      : `${cad.comparison.afterName} and ${sheet.comparison.afterName} agree: every added or removed line in one shows in the other within ${within}.`
    : [
        cadOnly.length ? `${plural(cadOnly.length, "CAD change")} in ${cad.comparison.afterName} ${cadOnly.length === 1 ? "is" : "are"} not on the sheet ${sheet.comparison.afterName}.` : "",
        sheetOnly.length ? `${plural(sheetOnly.length, "sheet change")} in ${sheet.comparison.afterName} ${sheetOnly.length === 1 ? "is" : "are"} not in the CAD file ${cad.comparison.afterName}.` : "",
        "Ask the author which file is current and for a matching reissue before replacing the earlier pair.",
      ].filter(Boolean).join(" ");
  return {
    cad: cad.comparison,
    sheet: sheet.comparison,
    pairToleranceMm: pairTol,
    agreedCount,
    cadOnlyCount: cadOnly.length,
    cadOnly: cadOnly.slice(0, maxListed),
    sheetOnlyCount: sheetOnly.length,
    sheetOnly: sheetOnly.slice(0, maxListed),
    summary,
  };
}
