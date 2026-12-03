import { pointInPolygon } from "../drawing/polygon-clip";
import type { ModelState, Vec2 } from "../types";
import { measureReferencePoints, REFERENCE_MEASUREMENT_MAX_ROWS } from "./reference-measurement";
import { isCalibrated } from "./space-geometry";
import type { PdfChangeRegion, ReferenceCarryForwardReceipt, ReferenceMeasurement, ReferenceMeasurementKind, ReferencePdfSourcePin, UnderlaySource } from "./types";

export const MAX_PDF_CHANGE_REGIONS = 8;
export const REFERENCE_AREA_CARRY_FORWARD_FEATURE = "spaces:reference-area-carry-forward";
export const REFERENCE_PDF_BYTES_DIGEST = /^sha256:[a-f0-9]{64}$/;

export interface PdfRigidAlignment {
  readonly cos: number
  readonly sin: number
  readonly angleDeg: number
  readonly translation: Vec2
  readonly secondAnchorResidual: number
}

interface AnchoredPage {
  readonly pageSize: Vec2
  /** PDF points from the lower left. Each pair is ordered by the same two features. */
  readonly anchors: readonly Vec2[]
}

export function validPdfPageSize(page: Vec2): boolean {
  return [page.x, page.y].every((v) => Number.isFinite(v) && v > 0 && v <= 1e9)
}

export function onPdfPage(point: Vec2, page: Vec2): boolean {
  return validPdfPageSize(page) && Number.isFinite(point.x) && Number.isFinite(point.y) &&
    point.x >= 0 && point.x <= page.x && point.y >= 0 && point.y <= page.y
}

/** Rigid map from the later page to the earlier one. Never fits by size, scaling or reflection. */
export function alignPdfRevisionAnchors(earlier: AnchoredPage, later: AnchoredPage): PdfRigidAlignment | string {
  if (earlier.anchors.length !== 2 || later.anchors.length !== 2) return 'Pick two corresponding anchors on each page.'
  if (earlier.anchors.some((p) => !onPdfPage(p, earlier.pageSize)) || later.anchors.some((p) => !onPdfPage(p, later.pageSize)))
    return 'Both anchors must be on their own verified page.'
  const [a, b] = earlier.anchors as readonly [Vec2, Vec2]
  const [c, d] = later.anchors as readonly [Vec2, Vec2]
  const ea = { x: b.x - a.x, y: b.y - a.y }, la = { x: d.x - c.x, y: d.y - c.y }
  const eLen = Math.hypot(ea.x, ea.y), lLen = Math.hypot(la.x, la.y)
  if (Math.min(eLen, lLen) < 8) return 'Choose two anchors at least 8 PDF points apart on each page.'
  const secondAnchorResidual = Math.abs(eLen - lLen)
  if (secondAnchorResidual > Math.max(0.1, 0.01 * Math.max(eLen, lLen)))
    return 'The anchor spans do not agree. Check the matching points. This comparison does not stretch either drawing.'
  const cos = (la.x * ea.x + la.y * ea.y) / (eLen * lLen)
  const sin = (la.x * ea.y - la.y * ea.x) / (eLen * lLen)
  return {
    cos, sin, angleDeg: Math.atan2(sin, cos) * 180 / Math.PI,
    translation: { x: a.x - (cos * c.x - sin * c.y), y: a.y - (sin * c.x + cos * c.y) },
    secondAnchorResidual,
  }
}

export function pdfChangeRegion(a: Vec2, b: Vec2, page: Vec2): PdfChangeRegion | undefined {
  if (!onPdfPage(a, page) || !onPdfPage(b, page) || Math.abs(a.x - b.x) < 1 || Math.abs(a.y - b.y) < 1) return
  return {
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
    max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
  }
}

export function movedToLater(p: Vec2, { cos, sin, translation }: PdfRigidAlignment): Vec2 {
  const x = p.x - translation.x, y = p.y - translation.y
  return { x: cos * x + sin * y, y: -sin * x + cos * y }
}

export function padPdfChangeRegion(region: PdfChangeRegion, margin: number): PdfChangeRegion {
  return { min: { x: region.min.x - margin, y: region.min.y - margin }, max: { x: region.max.x + margin, y: region.max.y + margin } }
}

/** Both axes must admit the same closed interval along the segment, including contact. */
function crossesMarkedRegion(a: Vec2, b: Vec2, { min, max }: PdfChangeRegion): boolean {
  let start = 0, end = 1
  for (const axis of ['x', 'y'] as const) {
    const delta = b[axis] - a[axis]
    if (delta === 0) {
      if (a[axis] < min[axis] || a[axis] > max[axis]) return false
      continue
    }
    const t0 = (min[axis] - a[axis]) / delta, t1 = (max[axis] - a[axis]) / delta
    start = Math.max(start, Math.min(t0, t1))
    end = Math.min(end, Math.max(t0, t1))
    if (start > end) return false
  }
  return true
}

export function referenceGeometryOverlapsChange(points: readonly Vec2[], kind: ReferenceMeasurementKind, region: PdfChangeRegion): boolean {
  if (points.length === 0) return false;
  const { min, max } = region
  if (points.some((p) => p.x >= min.x && p.x <= max.x && p.y >= min.y && p.y <= max.y)) return true
  if (kind === 'count') return false
  for (let i = 1; i < points.length; i++) {
    if (crossesMarkedRegion(points[i - 1]!, points[i]!, region)) return true
  }
  // With no boundary crossing, a contained marked region has all four corners inside the outline.
  return kind === 'area' && (
    crossesMarkedRegion(points.at(-1)!, points[0]!, region) ||
    pointInPolygon(min, points)
  )
}

export interface ReferenceAreaCarryInput {
  readonly expectedModelId: string;
  readonly expectedRevision: number;
  readonly fromUnderlayId: string;
  readonly fromMeasurementId: string;
  readonly fromSource: ReferencePdfSourcePin;
  readonly underlayId: string;
  readonly measurementId: string;
  readonly toSource: ReferencePdfSourcePin;
  readonly pageSize: Vec2;
  readonly expectedMmPerUnit: number;
  readonly earlierAnchors: readonly Vec2[];
  readonly laterAnchors: readonly Vec2[];
  readonly changedRegions: readonly PdfChangeRegion[];
  readonly note: string;
}

export function pdfMatchesReferencePin(source: UnderlaySource, pin: ReferencePdfSourcePin): source is ReferenceMeasurement["source"] {
  return source.format === "pdf" && source.provider === pin.provider && source.ref === pin.ref &&
    source.page === pin.page && source.sourceDigest === pin.sourceDigest;
}

export function hasUnreviewedAreaContours(row: ReferenceMeasurement): boolean {
  // Future or stacked drafts can carry these extra outlines even when this version only knows points.
  return "deduction" in row || "compoundArea" in row;
}

function oneSameArea(a: number, b: number): boolean {
  return Number.isFinite(a) && Number.isFinite(b) && a > 0 && b > 0 && Math.abs(a - b) <= 1e-10 * Math.max(a, b);
}

/** Validate an explicit review on a pinned model. The editor must freshly read both remote source pins before submitting. */
export function previewReferenceAreaCarryForward(model: ModelState, c: ReferenceAreaCarryInput):
  (ReferenceMeasurement & { readonly carriedFrom: ReferenceCarryForwardReceipt }) | string {
  if (model.modelId !== c.expectedModelId || model.revision !== c.expectedRevision)
    return "The saved model changed. Preview the carry-forward again.";
  if (!c.note.trim() || c.note.length > 400) return "Record why the area is still correct on the later drawing.";
  if (!REFERENCE_PDF_BYTES_DIGEST.test(c.fromSource.sourceDigest) || !REFERENCE_PDF_BYTES_DIGEST.test(c.toSource.sourceDigest) ||
      c.fromSource.sourceDigest === c.toSource.sourceDigest)
    return "Carry-forward needs two different original PDF digests. A preview-only pin is not enough.";
  const from = model.elements[c.fromUnderlayId];
  const to = model.elements[c.underlayId];
  const prior = from?.kind === "drawing_underlay" ? from.referenceMeasurements?.find((r) => r.id === c.fromMeasurementId) : undefined;
  if (!prior || prior.review !== "accepted" || !pdfMatchesReferencePin(prior.source, c.fromSource))
    return "The earlier accepted measurement no longer matches its saved source.";
  if (prior.kind !== "area" || hasUnreviewedAreaContours(prior))
    return "Carry-forward is only available for one simple area outline without deductions. Trace it again on the later drawing.";
  const source = to?.kind === "drawing_underlay" ? to.source : undefined;
  if (!to || to.kind !== "drawing_underlay" || !source || !pdfMatchesReferencePin(source, c.toSource))
    return "The selected target no longer matches the later drawing's saved source.";
  if (!isCalibrated(to) || to.calibration.mmPerUnit !== c.expectedMmPerUnit || to.calibration.mmPerUnit !== prior.calibration.mmPerUnit)
    return "Set and verify the later page's scale. An area with a different scale must be measured again.";
  const targetRows = to.referenceMeasurements ?? [];
  if (targetRows.length >= REFERENCE_MEASUREMENT_MAX_ROWS) return "This target page already has the maximum number of measurement records.";
  if (targetRows.some((r) => r.id === c.measurementId || (r.carriedFrom?.underlayId === c.fromUnderlayId &&
      r.carriedFrom.measurementId === c.fromMeasurementId && pdfMatchesReferencePin(r.source, c.toSource))))
    return "This area is already recorded on the later drawing.";

  const original = measureReferencePoints("area", prior.points, prior.pageSize, prior.calibration.mmPerUnit);
  if (typeof original === "string" || prior.quantity.kind !== "area" || !oneSameArea(original.value, prior.quantity.value))
    return "The earlier outline no longer reconciles with its accepted area.";
  const alignment = alignPdfRevisionAnchors(
    { pageSize: prior.pageSize, anchors: c.earlierAnchors }, { pageSize: c.pageSize, anchors: c.laterAnchors },
  );
  if (typeof alignment === "string") return alignment;
  if (!c.changedRegions.length || c.changedRegions.length > MAX_PDF_CHANGE_REGIONS ||
      c.changedRegions.some((r) => r.min.x >= r.max.x || r.min.y >= r.max.y || !pdfChangeRegion(r.min, r.max, c.pageSize)))
    return "Finish marking changed regions on the later drawing before reviewing an area.";
  const points = prior.points.map((p) => movedToLater(p, alignment));
  if (points.some((p) => !onPdfPage(p, c.pageSize)))
    return "Part of the earlier outline is outside the later page. Measure the area again.";
  const marginPt = Math.max(0.5, alignment.secondAnchorResidual);
  if (c.changedRegions.some((r) => referenceGeometryOverlapsChange(points, "area", padPdfChangeRegion(r, marginPt))))
    return "The earlier outline touches a marked change. Measure the area again.";
  const quantity = measureReferencePoints("area", points, c.pageSize, to.calibration.mmPerUnit);
  if (typeof quantity === "string" || !oneSameArea(quantity.value, original.value))
    return "The later outline does not reproduce the accepted quantity. Measure the area again.";

  return {
    id: c.measurementId, label: prior.label, kind: "area", source, calibration: to.calibration,
    pageSize: c.pageSize, points, quantity, review: "accepted", reviewNote: c.note.trim(),
    carriedFrom: {
      method: "rigid-two-anchor/v1", modelRevision: c.expectedRevision, underlayId: c.fromUnderlayId, measurementId: prior.id,
      source: prior.source, pageSize: prior.pageSize, earlierAnchors: c.earlierAnchors, laterAnchors: c.laterAnchors,
      changedRegions: c.changedRegions, marginPt, previousQuantity: prior.quantity, reviewReason: c.note.trim(),
    },
  };
}
