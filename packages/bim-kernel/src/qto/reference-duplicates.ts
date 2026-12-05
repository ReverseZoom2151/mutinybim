import { polygonBounds, triangulateSimplePolygon } from "../drawing/polygon-clip";
import { REFERENCE_MEASUREMENT_MAX_POINTS, type ReferenceMeasurementStatus } from "../spaces/reference-measurement";
import type { ReferenceMeasurementKind } from "../spaces/types";
import type { Vec2 } from "../types";

type DuplicateEvidence = "shared-pick" | "shared-segment" | "overlapping-area";
type Candidate = {
  readonly underlayId: string;
  readonly id: string;
  readonly label: string;
  readonly status: ReferenceMeasurementStatus;
  readonly source: { readonly provider: string; readonly ref: string; readonly page: number; readonly digest: string; readonly name: string };
  readonly pageSize: Vec2;
  readonly calibration?: { readonly mmPerUnit: number };
  readonly kind: ReferenceMeasurementKind;
  readonly unit: string;
  readonly points: readonly Vec2[];
};
type Bounds = NonNullable<ReturnType<typeof polygonBounds>>;

const MAX_ROWS = 1000;
const MAX_PAIRS = 4096;
const MAX_RESULTS = 50;
const GEOMETRY_BUDGET = 1_000_000;

function pageKey(row: Candidate): string {
  const { provider, ref, page, digest } = row.source;
  // Coordinates from different sources or calibrations aren't comparable, even if the labels match.
  return JSON.stringify([provider, ref, page, digest, row.pageSize.x, row.pageSize.y, row.calibration?.mmPerUnit, row.kind, row.unit]);
}

function overlaps(a: Bounds, b: Bounds, positive = false): boolean {
  const x = Math.min(a.max.x, b.max.x) - Math.max(a.min.x, b.min.x);
  const y = Math.min(a.max.y, b.max.y) - Math.max(a.min.y, b.min.y);
  return positive ? x > 0 && y > 0 : x >= 0 && y >= 0;
}

function cross(a: Vec2, b: Vec2, p: Vec2): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function sharedPath(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  for (let i = 1; i < a.length; i++) {
    const p = a[i - 1]!, q = a[i]!;
    const axis = Math.abs(q.x - p.x) >= Math.abs(q.y - p.y) ? "x" : "y";
    for (let j = 1; j < b.length; j++) {
      const r = b[j - 1]!, s = b[j]!;
      // Only a positive length on the very same line counts, not a crossing or shared endpoint.
      if (cross(p, q, r) === 0 && cross(p, q, s) === 0 &&
          Math.max(Math.min(p[axis], q[axis]), Math.min(r[axis], s[axis])) < Math.min(Math.max(p[axis], q[axis]), Math.max(r[axis], s[axis]))) return true;
    }
  }
  return false;
}

type Triangle = [Vec2, Vec2, Vec2];
type Reviewable = { readonly row: Candidate; readonly bounds: Bounds; triangles?: readonly { readonly points: Triangle; readonly bounds: Bounds }[] };

function trianglesOf(item: Reviewable) {
  return item.triangles ??= triangulateSimplePolygon(item.row.points, { preserveVertices: true }).map((triangle) => ({ points: triangle, bounds: polygonBounds(triangle)! }));
}

function separatedByEdge(a: Triangle, b: Triangle): boolean {
  return a.some((p, i) => b.every((q) => cross(p, a[(i + 1) % 3]!, q) <= 0));
}

function areaTouchesInside(a: Reviewable, b: Reviewable): boolean | undefined {
  const left = trianglesOf(a), right = trianglesOf(b);
  if (!left.length || !right.length) return undefined;
  for (const p of left) {
    for (const q of right) {
      // Triangle edges are CCW. Exact boundary contact is not positive area.
      if (overlaps(p.bounds, q.bounds, true) && !separatedByEdge(p.points, q.points) && !separatedByEdge(q.points, p.points)) return true;
    }
  }
  return false;
}

function candidateOrder(a: Candidate, b: Candidate): number {
  if (a.underlayId !== b.underlayId) return a.underlayId < b.underlayId ? -1 : 1;
  return a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
}

/** Advisory only: never rewrites measurements, reports or a scope decision. */
export function reviewPossiblePdfDuplicates(rows: readonly Candidate[]) {
  const accepted = rows.filter((row) => row.status === "accepted").sort(candidateOrder);
  const groups = new Map<string, Reviewable[]>();
  const findings: Array<{ readonly evidence: DuplicateEvidence; readonly a: Candidate; readonly b: Candidate }> = [];
  let limited = accepted.length > MAX_ROWS, uncheckable = 0, pairs = 0, remainingWork = GEOMETRY_BUDGET;
  for (const row of accepted.slice(0, MAX_ROWS)) {
    const minPoints = row.kind === "count" ? 1 : row.kind === "length" ? 2 : 3;
    if (row.points.length < minPoints || row.points.length > REFERENCE_MEASUREMENT_MAX_POINTS ||
        !row.calibration || !Number.isFinite(row.calibration.mmPerUnit) || row.calibration.mmPerUnit <= 0 ||
        ![row.pageSize.x, row.pageSize.y].every((v) => Number.isFinite(v) && v > 0) || row.points.some((p) =>
          !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > row.pageSize.x || p.y > row.pageSize.y)) {
      uncheckable++;
      continue;
    }
    const key = pageKey(row);
    const group = groups.get(key) ?? [];
    group.push({ row, bounds: polygonBounds(row.points)! });
    groups.set(key, group);
  }
  scan: for (const group of groups.values()) {
    for (let i = 0; i < group.length; i++) {
      const a = group[i]!;
      for (let j = i + 1; j < group.length; j++) {
        const b = group[j]!;
        if (pairs >= MAX_PAIRS || findings.length >= MAX_RESULTS) {
          limited = true;
          break scan;
        }
        pairs++;
        if (!overlaps(a.bounds, b.bounds, a.row.kind === "area")) continue;
        const left = a.row.points, right = b.row.points, kind = a.row.kind;
        // Bound comparisons even on many detailed traces. Cached triangles aren't rebuilt for each pair.
        const work = kind === "count" ? left.length + right.length : left.length * right.length + (kind === "area" ?
          (a.triangles ? 0 : left.length ** 3) + (b.triangles ? 0 : right.length ** 3) : 0);
        if (work > remainingWork) {
          limited = true;
          continue;
        }
        remainingWork -= work;
        let evidence: DuplicateEvidence | undefined;
        if (kind === "count") {
          const picked = new Set(left.map((p) => `${p.x},${p.y}`));
          if (right.some((p) => picked.has(`${p.x},${p.y}`))) evidence = "shared-pick";
        } else if (kind === "length") {
          if (sharedPath(left, right)) evidence = "shared-segment";
        } else {
          const overlapsArea = areaTouchesInside(a, b);
          if (overlapsArea === undefined) limited = true;
          if (overlapsArea) evidence = "overlapping-area";
        }
        if (evidence) findings.push({ evidence, a: a.row, b: b.row });
      }
    }
  }
  return { findings, limited, uncheckable };
}
