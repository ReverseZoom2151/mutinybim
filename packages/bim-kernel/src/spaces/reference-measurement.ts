import { measure, type Measure } from "@permitzip/bim-units";
import { canonicalJson } from "../canonical";
import type { Vec2 } from "../types";
import type { DrawingUnderlay, ReferenceMeasurement, ReferenceMeasurementKind, ReferenceMeasurementRegion, ReferenceMeasurementRegions, ReferenceRegionBounds } from "./types";

export const REFERENCE_MEASUREMENTS_FEATURE = "spaces:reference-measurements";
export const REFERENCE_MEASUREMENT_REGIONS_FEATURE = "spaces:reference-measurement-regions";
export const REFERENCE_MEASUREMENT_MAX_POINTS = 200;
export const REFERENCE_MEASUREMENT_MAX_ROWS = 200;
export const REFERENCE_MEASUREMENT_MAX_REGIONS = 32;
export const REFERENCE_SOURCE_DIGEST = /^(sha256|preview-sha256):[a-f0-9]{64}$/;

export type ReferenceMeasurementStatus = "pending" | "accepted" | "omitted" | "stale" | "unverified";

/** Current bytes are checked separately from the model's pin. No observation means no verified acceptance. */
export function referenceMeasurementStatus(underlay: DrawingUnderlay, row: ReferenceMeasurement, observedDigest?: string): ReferenceMeasurementStatus {
  if (row.review === "omitted") return "omitted";
  const { source, calibration } = underlay;
  if (source.format !== "pdf" || source.provider !== row.source.provider || source.ref !== row.source.ref ||
      source.page !== row.source.page || source.sourceDigest !== row.source.sourceDigest ||
      (observedDigest !== undefined && observedDigest !== row.source.sourceDigest)) return "stale";
  if (row.region) {
    const region = referenceRegionFor(underlay.referenceRegions, row.kind, row.points, row.pageSize);
    if (typeof region === "string" || referenceRegionKey(region) !== referenceRegionKey(row.region)) return "stale";
  } else if (underlay.referenceRegions || calibration?.mmPerUnit !== row.calibration.mmPerUnit) return "stale";
  return row.review === "accepted" && observedDigest === undefined ? "unverified" : row.review;
}

export function referenceRegionKey(region: ReferenceMeasurementRegion): string {
  const { id, label, mmPerUnit, bounds, basis } = region;
  return canonicalJson({ id, label, mmPerUnit, bounds, basis });
}

export function referencePointInBounds(point: Vec2, { min, max }: ReferenceRegionBounds): boolean {
  return point.x >= min.x && point.x <= max.x && point.y >= min.y && point.y <= max.y;
}

export function referenceBoundsOverlap(a: ReferenceRegionBounds, b: ReferenceRegionBounds): boolean {
  return a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y;
}

export function validReferenceRegionBounds(bounds: ReferenceRegionBounds, pageSize: Vec2): boolean {
  const { min, max } = bounds;
  return max.x > min.x && max.y > min.y && referencePointInBounds(min, { min: { x: 0, y: 0 }, max: pageSize }) &&
    referencePointInBounds(max, { min: { x: 0, y: 0 }, max: pageSize });
}

function cross(a: Vec2, b: Vec2, p: Vec2): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function onSegment(a: Vec2, b: Vec2, p: Vec2): boolean {
  return p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y);
}

function intersects(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const ac = cross(a, b, c), ad = cross(a, b, d), ca = cross(c, d, a), cb = cross(c, d, b);
  return (Math.sign(ac) * Math.sign(ad) < 0 && Math.sign(ca) * Math.sign(cb) < 0) ||
    (ac === 0 && onSegment(a, b, c)) || (ad === 0 && onSegment(a, b, d)) ||
    (ca === 0 && onSegment(c, d, a)) || (cb === 0 && onSegment(c, d, b));
}

/** Run after vertex checks, so an edge that touches a different region still isn't silently measured. */
function traceTouches(kind: ReferenceMeasurementKind, points: readonly Vec2[], bounds: ReferenceRegionBounds): boolean {
  if (points.some((p) => referencePointInBounds(p, bounds))) return true;
  if (kind === "count") return false;
  const { min, max } = bounds;
  const corners = [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
  const edges = kind === "area" ? points.length : points.length - 1;
  let containsCorner = false;
  for (let i = 0; i < edges; i++) {
    const a = points[i]!, b = points[(i + 1) % points.length]!;
    if (corners.some((c, j) => intersects(a, b, c, corners[(j + 1) % 4]!))) return true;
    // No edge intersects the rectangle. A closed area can still surround it.
    if (kind === "area" && (a.y > min.y) !== (b.y > min.y) &&
      min.x < a.x + ((b.x - a.x) * (min.y - a.y)) / (b.y - a.y)) containsCorner = !containsCorner;
  }
  return containsCorner;
}

/** Every edge and the filled interior must use one scale. There is no page-scale fallback in regional mode. */
export function referenceRegionFor(configuration: ReferenceMeasurementRegions | undefined, kind: ReferenceMeasurementKind, points: readonly Vec2[], pageSize: Vec2): ReferenceMeasurementRegion | string {
  if (!configuration || !configuration.regions.length) return "Add a calibrated PDF region before recording a measurement.";
  if (configuration.pageSize.x !== pageSize.x || configuration.pageSize.y !== pageSize.y)
    return "The current page size does not match the saved regions.";
  if (!points.length) return "Pick points inside one calibrated PDF region.";
  const regions = configuration.regions;
  if (regions.some((r) => !validReferenceRegionBounds(r.bounds, pageSize) || !Number.isFinite(r.mmPerUnit) || r.mmPerUnit <= 0))
    return "A saved PDF region is not calibrated for this page.";
  // A rectangle is convex, so all segments and any simple outline's interior stay within their candidate.
  const selected = regions.find((r) => points.every((p) => referencePointInBounds(p, r.bounds)));
  if (!selected) return "The measurement must stay inside one calibrated PDF region.";
  if (regions.some((r) => r !== selected && traceTouches(kind, points, r.bounds)))
    return "The measurement touches more than one calibrated PDF region.";
  return selected;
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
