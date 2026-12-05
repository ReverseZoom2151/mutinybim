import type { Measure } from "@permitzip/bim-units";
import { pointInPolygon } from "../drawing/polygon-clip";
import type { ModelState, Vec2 } from "../types";
import { measureReferenceCompoundArea, REFERENCE_AREA_MAX_DEDUCTIONS, REFERENCE_AREA_MAX_REGIONS, REFERENCE_MEASUREMENT_MAX_POINTS, REFERENCE_MEASUREMENT_MAX_ROWS } from "./reference-measurement";
import { isCalibrated } from "./space-geometry";
import type { PdfChangeRegion, ReferenceAreaRegion, ReferenceCarryForwardReceipt, ReferenceCompoundArea, ReferenceMeasurement, ReferenceMeasurementKind, ReferencePdfSourcePin, UnderlaySource } from "./types";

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
  return validPdfPageSize(page) && Boolean(point) && Number.isFinite(point.x) && Number.isFinite(point.y) &&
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
  return source?.format === "pdf" && source.provider === pin.provider && source.ref === pin.ref &&
    source.page === pin.page && source.sourceDigest === pin.sourceDigest;
}

export interface SavedPdfArea {
  readonly representation: "simple" | "deduction" | "compound";
  readonly regions: readonly ReferenceAreaRegion[];
  readonly measured: ReferenceCompoundArea;
}

function sameAreaMeasure(a: Measure, b: Measure | undefined): boolean {
  return b?.kind === "area" && Number.isFinite(b.value) && b.value >= 0 &&
    Math.abs(a.value - b.value) <= 1e-10 * Math.max(a.value, b.value);
}

function sameAreaBreakdown(a: ReferenceCompoundArea, b: ReferenceCompoundArea): boolean {
  return sameAreaMeasure(a.gross, b.gross) && sameAreaMeasure(a.excluded, b.excluded) && sameAreaMeasure(a.net, b.net) &&
    a.regions.length === b.regions.length && a.regions.every((part, i) => {
      const prior = b.regions[i]!;
      return sameAreaMeasure(part.gross, prior.gross) && sameAreaMeasure(part.excluded, prior.excluded) &&
        sameAreaMeasure(part.net, prior.net) && part.deductions.length === prior.deductions.length &&
        part.deductions.every((hole, j) => sameAreaMeasure(hole.excluded, prior.deductions[j]?.excluded));
    });
}

/** Rebuild the saved area from its complete evidence. Never treat missing outlines as zero deductions. */
export function readSavedPdfArea(row: ReferenceMeasurement): SavedPdfArea | string {
  const missing = "The saved area does not have a complete, valid set of outlines and deductions.";
  if (row.kind !== "area" || ("compoundArea" in row && "deduction" in row)) return missing;
  if (!row.pageSize || !validPdfPageSize(row.pageSize) || !Number.isFinite(row.calibration?.mmPerUnit) || row.calibration.mmPerUnit <= 0) return missing;
  let totalPoints = 0;
  function readPoints(value: unknown): value is readonly Vec2[] {
    if (!Array.isArray(value) || value.length < 3) return false;
    totalPoints += value.length;
    return totalPoints <= REFERENCE_MEASUREMENT_MAX_POINTS && value.every((p: unknown) =>
      p !== null && typeof p === "object" && "x" in p && "y" in p && Number.isFinite(p.x) && Number.isFinite(p.y));
  }
  const regions: ReferenceAreaRegion[] = [];
  let representation: SavedPdfArea["representation"] = "simple";
  if ("compoundArea" in row) {
    const saved = row.compoundArea;
    if (!saved || !Array.isArray(saved.regions) || saved.regions.length < 1 || saved.regions.length > REFERENCE_AREA_MAX_REGIONS) return missing;
    for (const region of saved.regions) {
      if (!region || !readPoints(region.points) || !Array.isArray(region.deductions) || region.deductions.length > REFERENCE_AREA_MAX_DEDUCTIONS) return missing;
      const deductions: (readonly Vec2[])[] = [];
      for (const hole of region.deductions) {
        if (!hole || !readPoints(hole.points)) return missing;
        deductions.push(hole.points);
      }
      regions.push({ points: region.points, deductions });
    }
    // The compatibility field must describe the very same primary outline.
    const primary = regions[0]!.points;
    if (!Array.isArray(row.points) || row.points.length !== primary.length ||
        primary.some((p, i) => p.x !== row.points[i]?.x || p.y !== row.points[i]?.y)) return missing;
    representation = "compound";
  } else {
    if (!readPoints(row.points)) return missing;
    const deductions: (readonly Vec2[])[] = [];
    if ("deduction" in row) {
      if (!row.deduction || !readPoints(row.deduction.points)) return missing;
      deductions.push(row.deduction.points);
      representation = "deduction";
    }
    regions.push({ points: row.points, deductions });
  }
  const measured = measureReferenceCompoundArea(regions, row.pageSize, row.calibration.mmPerUnit);
  if (typeof measured === "string" || !sameAreaMeasure(measured.net, row.quantity) ||
      (row.deduction && (!sameAreaMeasure(measured.gross, row.deduction.gross) || !sameAreaMeasure(measured.excluded, row.deduction.excluded))) ||
      (row.compoundArea && !sameAreaBreakdown(measured, row.compoundArea)))
    return "The earlier outlines do not reconcile with the accepted area and deductions.";
  return { representation, regions, measured };
}

/** Move every contour by the same rigid fit. Refuse even a partially off-page or numerically changed area. */
export function measurePdfAreaOnLaterPage(area: SavedPdfArea, alignment: PdfRigidAlignment, pageSize: Vec2, mmPerUnit: number):
  { readonly regions: readonly ReferenceAreaRegion[]; readonly measured: ReferenceCompoundArea } | string {
  const transformed = (points: readonly Vec2[]) => points.map((p) => movedToLater(p, alignment));
  const regions = area.regions.map(({ points, deductions }) => ({ points: transformed(points), deductions: deductions.map(transformed) }));
  if (regions.some((r) => [r.points, ...r.deductions].some((loop) => loop.some((p) => !onPdfPage(p, pageSize)))))
    return "Part of an earlier outline is outside the later page. Measure the area again.";
  const measured = measureReferenceCompoundArea(regions, pageSize, mmPerUnit);
  if (typeof measured === "string" || !sameAreaBreakdown(measured, area.measured))
    return "The later outlines do not reproduce the accepted quantities. Measure the area again.";
  return { regions, measured };
}

/** Count contact with any outline. Without a crossing, a point detects full containment in an outer or a hole. */
export function referenceAreaGeometryOverlapsChange(regions: readonly ReferenceAreaRegion[], change: PdfChangeRegion): boolean {
  function touches(points: readonly Vec2[]) {
    return points.some((p, i) => crossesMarkedRegion(p, points[(i + 1) % points.length]!, change));
  }
  return regions.some(({ points, deductions }) =>
    touches(points) || deductions.some(touches) ||
    (pointInPolygon(change.min, points, 0) && !deductions.some((loop) => pointInPolygon(change.min, loop, 0))));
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
  if (prior.kind !== "area") return "Carry-forward is available for reviewed areas. Trace this measurement again on the later drawing.";
  const original = readSavedPdfArea(prior);
  if (typeof original === "string") return original;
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

  const alignment = alignPdfRevisionAnchors(
    { pageSize: prior.pageSize, anchors: c.earlierAnchors }, { pageSize: c.pageSize, anchors: c.laterAnchors },
  );
  if (typeof alignment === "string") return alignment;
  if (!c.changedRegions.length || c.changedRegions.length > MAX_PDF_CHANGE_REGIONS ||
      c.changedRegions.some((r) => r.min.x >= r.max.x || r.min.y >= r.max.y || !pdfChangeRegion(r.min, r.max, c.pageSize)))
    return "Finish marking changed regions on the later drawing before reviewing an area.";
  const later = measurePdfAreaOnLaterPage(original, alignment, c.pageSize, to.calibration.mmPerUnit);
  if (typeof later === "string") return later;
  const marginPt = Math.max(0.5, alignment.secondAnchorResidual);
  if (c.changedRegions.some((r) => referenceAreaGeometryOverlapsChange(later.regions, padPdfChangeRegion(r, marginPt))))
    return "The earlier area or an outline touches a marked change. Measure the area again.";

  return {
    id: c.measurementId, label: prior.label, kind: "area", source, calibration: to.calibration,
    pageSize: c.pageSize, points: later.regions[0]!.points, quantity: later.measured.net, review: "accepted", reviewNote: c.note.trim(),
    ...(original.representation === "compound" ? { compoundArea: later.measured } : {}),
    ...(original.representation === "deduction" ? { deduction: {
      points: later.regions[0]!.deductions[0]!, gross: later.measured.gross, excluded: later.measured.excluded,
    } } : {}),
    carriedFrom: {
      method: "rigid-two-anchor/v1", modelRevision: c.expectedRevision, underlayId: c.fromUnderlayId, measurementId: prior.id,
      source: prior.source, pageSize: prior.pageSize, earlierAnchors: c.earlierAnchors, laterAnchors: c.laterAnchors,
      changedRegions: c.changedRegions, marginPt, previousQuantity: prior.quantity, reviewReason: c.note.trim(),
    },
  };
}
