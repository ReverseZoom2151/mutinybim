import { measure, type Measure } from "@permitzip/bim-units";
import { canonicalJson } from "../canonical";
import type { Vec2 } from "../types";
import type { DrawingUnderlay, ReferenceAxisControl, ReferenceAxisSpan, ReferenceMeasurement, ReferenceMeasurementAxes, ReferenceMeasurementKind, ReferenceMeasurementRegion, ReferenceMeasurementRegions, ReferenceRegionBounds } from "./types";

export const REFERENCE_MEASUREMENTS_FEATURE = "spaces:reference-measurements";
export const REFERENCE_MEASUREMENT_REGIONS_FEATURE = "spaces:reference-measurement-regions";
export const REFERENCE_MEASUREMENT_AXES_FEATURE = "spaces:reference-measurement-axes";
export const REFERENCE_AXIS_CONTROL_FEATURE = "spaces:reference-axis-control";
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
  if (row.axes) {
    if (underlay.referenceRegions || !underlay.referenceAxes || referenceAxesKey(underlay.referenceAxes) !== referenceAxesKey(row.axes)) return "stale";
  } else if (row.region) {
    const region = referenceRegionFor(underlay.referenceRegions, row.kind, row.points, row.pageSize);
    if (underlay.referenceAxes || typeof region === "string" || referenceRegionKey(region) !== referenceRegionKey(row.region)) return "stale";
  } else if (underlay.referenceAxes || underlay.referenceRegions || calibration?.mmPerUnit !== row.calibration.mmPerUnit) return "stale";
  return row.review === "accepted" && observedDigest === undefined ? "unverified" : row.review;
}

export function referenceAxesKey(axes: ReferenceMeasurementAxes): string {
  const { calibrationId, pageSize, horizontal, vertical, mmPerXUnit, mmPerYUnit, diagonalControl } = axes;
  return canonicalJson({ calibrationId, pageSize, horizontal, vertical, mmPerXUnit, mmPerYUnit, ...(diagonalControl ? { diagonalControl } : {}) });
}

/** Only explicit spans parallel to the visible PDF axes can establish separate corrections. */
export function calibrateReferenceAxes(pageSize: Vec2, horizontal: ReferenceAxisSpan, vertical: ReferenceAxisSpan, diagonal?: ReferenceAxisControl): Omit<ReferenceMeasurementAxes, "calibrationId"> | string {
  const bounds = { min: { x: 0, y: 0 }, max: pageSize };
  if (![pageSize.x, pageSize.y].every((v) => Number.isFinite(v) && v > 0) ||
      ![horizontal.a, horizontal.b, vertical.a, vertical.b].every((p) => referencePointInBounds(p, bounds)))
    return "Both reference spans must be on the PDF page.";
  if (horizontal.a.y !== horizontal.b.y || vertical.a.x !== vertical.b.x)
    return "Use a horizontal span and a vertical span aligned with the page axes.";
  const x = Math.abs(horizontal.b.x - horizontal.a.x), y = Math.abs(vertical.b.y - vertical.a.y);
  if (x <= 1e-9 || y <= 1e-9) return "Each reference span must have two distinct points.";
  const mmPerXUnit = horizontal.distanceMm / x, mmPerYUnit = vertical.distanceMm / y;
  if (![mmPerXUnit, mmPerYUnit].every((v) => v > 0 && Number.isFinite(v))) return "Each reference span needs a positive known distance.";
  const axes = { pageSize, horizontal, vertical, mmPerXUnit, mmPerYUnit };
  if (!diagonal) return axes;
  const dx = Math.abs(diagonal.b.x - diagonal.a.x), dy = Math.abs(diagonal.b.y - diagonal.a.y);
  if (![diagonal.a, diagonal.b].every((p) => referencePointInBounds(p, bounds)) || dx <= 1e-9 || dy <= 1e-9)
    return "An independent check needs two on-page points with different X and Y coordinates.";
  if (!Number.isFinite(diagonal.distanceMm) || diagonal.distanceMm <= 0 ||
      !Number.isFinite(diagonal.toleranceMm) || diagonal.toleranceMm < 0 || diagonal.toleranceMm >= diagonal.distanceMm)
    return "Enter a positive known diagonal distance and a smaller, nonnegative tolerance.";
  const predicted = Math.hypot(dx * mmPerXUnit, dy * mmPerYUnit);
  const residualMm = Math.abs(predicted - diagonal.distanceMm);
  if (!Number.isFinite(residualMm) || residualMm > diagonal.toleranceMm)
    return "The independent diagonal does not match these X/Y scales within the stated tolerance. A skewed or warped scan cannot use this correction.";
  return { ...axes, diagonalControl: { ...diagonal, residualMm } };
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
export function measureReferencePoints(kind: ReferenceMeasurementKind, points: readonly Vec2[], pageSize: Vec2, scale: number | Pick<ReferenceMeasurementAxes, "mmPerXUnit" | "mmPerYUnit">): Measure | string {
  const min = kind === "count" ? 1 : kind === "length" ? 2 : 3;
  if (points.length < min) return `Pick at least ${min} point${min === 1 ? "" : "s"} on the page.`;
  if (points.length > REFERENCE_MEASUREMENT_MAX_POINTS) return "There are too many points for one measurement.";
  const xScale = typeof scale === "number" ? scale : scale.mmPerXUnit, yScale = typeof scale === "number" ? scale : scale.mmPerYUnit;
  if (![pageSize.x, pageSize.y, xScale, yScale].every((v) => Number.isFinite(v) && v > 0) ||
      points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > pageSize.x || p.y > pageSize.y)) return "Every point must be on the calibrated page.";
  if (new Set(points.map((p) => `${p.x},${p.y}`)).size !== points.length) return "Pick each point once. The area closes itself.";
  if (kind === "count") return measure("count", points.length, "ea");
  if (kind === "length") {
    let length = 0;
    for (let i = 1; i < points.length; i++) {
      const dx = points[i]!.x - points[i - 1]!.x, dy = points[i]!.y - points[i - 1]!.y;
      length += typeof scale === "number" ? Math.hypot(dx, dy) : Math.hypot(dx * xScale, dy * yScale);
    }
    const mm = typeof scale === "number" ? length * scale : length;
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
  const area = Math.abs(twiceArea) * 0.5 * (typeof scale === "number" ? scale ** 2 : xScale * yScale);
  return Number.isFinite(area) && area > 0 ? measure("area", area, "mm2") : "The outline encloses no measurable area.";
}
