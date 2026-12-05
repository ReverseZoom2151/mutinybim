import { measure, type Measure } from "@permitzip/bim-units";
import { pointInPolygon } from "../drawing/polygon-clip";
import type { Vec2 } from "../types";
import type { DrawingUnderlay, MeasuredReferenceAreaRegion, ReferenceAreaRegion, ReferenceCompoundArea, ReferenceMeasurement, ReferenceMeasurementKind } from "./types";

export const REFERENCE_MEASUREMENTS_FEATURE = "spaces:reference-measurements";
export const REFERENCE_AREA_DEDUCTION_FEATURE = "spaces:reference-area-deduction";
export const REFERENCE_COMPOUND_AREA_FEATURE = "spaces:reference-compound-area";
export const REFERENCE_MEASUREMENT_MAX_POINTS = 200;
export const REFERENCE_MEASUREMENT_MAX_ROWS = 200;
export const REFERENCE_AREA_MAX_REGIONS = 16;
export const REFERENCE_AREA_MAX_DEDUCTIONS = 16;
export const REFERENCE_SOURCE_DIGEST = /^(sha256|preview-sha256):[a-f0-9]{64}$/;

export type ReferenceMeasurementStatus = "pending" | "accepted" | "omitted" | "stale" | "unverified";

/** Current bytes are checked separately from the model's pin. No observation means no verified acceptance. */
export function referenceMeasurementStatus(underlay: DrawingUnderlay, row: ReferenceMeasurement, observedDigest?: string): ReferenceMeasurementStatus {
  if (row.review === "omitted") return "omitted";
  const { source, calibration } = underlay;
  if (source.format !== "pdf" || source.provider !== row.source.provider || source.ref !== row.source.ref ||
      source.page !== row.source.page || source.sourceDigest !== row.source.sourceDigest ||
      calibration?.mmPerUnit !== row.calibration.mmPerUnit || (observedDigest !== undefined && observedDigest !== row.source.sourceDigest)) return "stale";
  return row.review === "accepted" && observedDigest === undefined ? "unverified" : row.review;
}

function cross(a: Vec2, b: Vec2, p: Vec2): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function onSegment(a: Vec2, b: Vec2, p: Vec2): boolean {
  return p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
}

function intersects(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const ac = cross(a, b, c), ad = cross(a, b, d), ca = cross(c, d, a), cb = cross(c, d, b);
  if (![ac, ad, ca, cb].every(Number.isFinite)) return true;
  return (Math.sign(ac) * Math.sign(ad) < 0 && Math.sign(ca) * Math.sign(cb) < 0) ||
    (ac === 0 && onSegment(a, b, c)) || (ad === 0 && onSegment(a, b, d)) ||
    (ca === 0 && onSegment(c, d, a)) || (cb === 0 && onSegment(c, d, b));
}

/** Count picked points, measure a polyline, or close and measure one simple outline. */
export function measureReferencePoints(kind: ReferenceMeasurementKind, points: readonly Vec2[], pageSize: Vec2, mmPerUnit: number): Measure | string {
  const min = kind === "count" ? 1 : kind === "length" ? 2 : 3;
  if (points.length < min) return `Pick at least ${min} point${min === 1 ? "" : "s"} on the page.`;
  if (points.length > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement.";
  if (![pageSize.x, pageSize.y, mmPerUnit].every((v) => Number.isFinite(v) && v > 0) ||
      points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > pageSize.x || p.y > pageSize.y)) return "Every point must be on the calibrated page.";
  if (new Set(points.map((p) => `${p.x},${p.y}`)).size !== points.length) return "Pick each point once. The area closes itself.";
  if (kind === "count") return measure("count", points.length, "ea");
  if (kind === "length") {
    let length = 0;
    for (let i = 1; i < points.length; i++) length += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
    const mm = length * mmPerUnit;
    return Number.isFinite(mm) && mm > 0 ? measure("length", mm, "mm") : "The length is not measurable.";
  }
  const size = points.length;
  let twiceArea = 0;
  // Translate to the first point to avoid cancellation for small outlines far from the origin.
  const origin = points[0]!;
  for (let i = 0; i < size; i++) {
    const a = points[i]!, b = points[(i + 1) % size]!, prior = points[(i + size - 1) % size]!;
    if (cross(prior, a, b) === 0 && (onSegment(prior, a, b) || onSegment(a, b, prior))) return "The outline doubles back on itself.";
    twiceArea += cross(origin, a, b);
    for (let j = i + 2; j < size; j++) {
      if (i === 0 && j === size - 1) continue;
      if (intersects(a, b, points[j]!, points[(j + 1) % size]!)) return "The outline crosses or touches itself.";
    }
  }
  const area = Math.abs(twiceArea) * 0.5 * mmPerUnit ** 2;
  return Number.isFinite(area) && area > 0 ? measure("area", area, "mm2") : "The outline encloses no measurable area.";
}

function boundariesMeet(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  for (let i = 0; i < a.length; i++) {
    for (let j = 0; j < b.length; j++) {
      if (intersects(a[i]!, a[(i + 1) % a.length]!, b[j]!, b[(j + 1) % b.length]!)) return true;
    }
  }
  return false;
}

/** Call only with simple, non-empty outlines. With no crossings, one point detects containment. */
function separate(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  return !boundariesMeet(a, b) && !pointInPolygon(a[0]!, b, 0) && !pointInPolygon(b[0]!, a, 0);
}

function measureAreaRegion(region: ReferenceAreaRegion, pageSize: Vec2, mmPerUnit: number): MeasuredReferenceAreaRegion | string {
  const { points, deductions } = region;
  const gross = measureReferencePoints("area", points, pageSize, mmPerUnit);
  if (typeof gross === "string") return `Outer outline: ${gross}`;
  const measured: { points: readonly Vec2[]; excluded: Measure }[] = [];
  let deducted = 0;
  for (const [i, loop] of deductions.entries()) {
    const area = measureReferencePoints("area", loop, pageSize, mmPerUnit);
    if (typeof area === "string") return `${deductions.length === 1 ? "Deduction outline" : `Deduction ${i + 1}`}: ${area}`;
    if (!pointInPolygon(loop[0]!, points, 0) || boundariesMeet(loop, points))
      return "The deduction must stay strictly inside the outer area without touching or crossing its boundary.";
    const other = measured.findIndex((previous) => !separate(previous.points, loop));
    if (other !== -1) return `Deductions ${other + 1} and ${i + 1} must not overlap, touch, or enclose each other.`;
    measured.push({ points: loop, excluded: area });
    deducted += area.value;
  }
  const net = gross.value - deducted;
  if (!(net > 0) || !Number.isFinite(net)) return "The deductions leave no measurable net area.";
  return { points, gross, excluded: measure("area", deducted, "m2"), net: measure("area", net, "m2"), deductions: measured };
}

/** Reuse the same region validation for old single-deduction rows and new compound ones. */
export function measureReferenceAreaDeduction(points: readonly Vec2[], deductionPoints: readonly Vec2[], pageSize: Vec2, mmPerUnit: number):
  { readonly gross: Measure; readonly excluded: Measure; readonly net: Measure } | string {
  if (points.length + deductionPoints.length > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement and its deduction.";
  const result = measureAreaRegion({ points, deductions: [deductionPoints] }, pageSize, mmPerUnit);
  if (typeof result === "string") return result;
  const { gross, excluded, net } = result;
  return { gross, excluded, net };
}

/** Measure disjoint regions on one calibrated page. O(points²) on at most 200 explicitly provided points. */
export function measureReferenceCompoundArea(regions: readonly ReferenceAreaRegion[], pageSize: Vec2, mmPerUnit: number): ReferenceCompoundArea | string {
  if (regions.length === 0 || regions.length > REFERENCE_AREA_MAX_REGIONS) return `Draw between 1 and ${REFERENCE_AREA_MAX_REGIONS} regions.`;
  let pointCount = 0;
  for (const region of regions) {
    if (region.deductions.length > REFERENCE_AREA_MAX_DEDUCTIONS) return `One region can have at most ${REFERENCE_AREA_MAX_DEDUCTIONS} deductions.`;
    pointCount += region.points.length + region.deductions.reduce((sum, loop) => sum + loop.length, 0);
  }
  if (pointCount > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement. Count all outlines and deductions.";
  const measured: MeasuredReferenceAreaRegion[] = [];
  let gross = 0, excluded = 0;
  for (const [i, region] of regions.entries()) {
    const result = measureAreaRegion(region, pageSize, mmPerUnit);
    if (typeof result === "string") return `Region ${i + 1}: ${result}`;
    const other = measured.findIndex((previous) => !separate(previous.points, result.points));
    if (other !== -1) return `Regions ${other + 1} and ${i + 1} must not overlap, touch, or enclose each other.`;
    measured.push(result);
    gross += result.gross.value;
    excluded += result.excluded.value;
  }
  const net = gross - excluded;
  if (!(net > 0) || !Number.isFinite(net)) return "The regions leave no measurable net area.";
  return { gross: measure("area", gross, "m2"), excluded: measure("area", excluded, "m2"), net: measure("area", net, "m2"), regions: measured };
}
