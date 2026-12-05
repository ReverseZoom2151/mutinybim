import { canonicalJson } from "../canonical";
import { measure, type Measure } from "@permitzip/bim-units";
import { pointInPolygon } from "../drawing/polygon-clip";
import type { Vec2 } from "../types";
import type { CrossPageReferenceArea, CrossPageReferenceAreaSection, CrossSourceAreaMode, CrossSourceAreaRegistration, DrawingUnderlay, MeasuredReferenceAreaRegion, ReferenceAreaRegion, ReferenceCompoundArea, ReferenceMeasurement, ReferenceMeasurementKind } from "./types";
import { unionOfRegisteredAreas } from "./reference-area-union";
import { sourceToModel } from "./space-geometry";

export const REFERENCE_MEASUREMENTS_FEATURE = "spaces:reference-measurements";
export const REFERENCE_AREA_DEDUCTION_FEATURE = "spaces:reference-area-deduction";
export const REFERENCE_COMPOUND_AREA_FEATURE = "spaces:reference-compound-area";
export const CROSS_PAGE_REFERENCE_AREA_FEATURE = "spaces:cross-page-reference-area";
export const CROSS_SOURCE_REFERENCE_AREA_FEATURE = "spaces:cross-source-reference-area";
export const CROSS_SOURCE_REFERENCE_MAX_PAGES = 12;
export const REFERENCE_MEASUREMENT_MAX_POINTS = 200;
export const REFERENCE_MEASUREMENT_MAX_ROWS = 200;
export const REFERENCE_AREA_MAX_REGIONS = 16;
export const REFERENCE_AREA_MAX_DEDUCTIONS = 16;
export const REFERENCE_SOURCE_DIGEST = /^(sha256|preview-sha256):[a-f0-9]{64}$/;

export type ReferenceMeasurementStatus = "pending" | "accepted" | "omitted" | "stale" | "unverified";

export interface CrossPageReferenceObservations {
  readonly getUnderlay: (id: string) => DrawingUnderlay | undefined;
  readonly observedDigests?: ReadonlyMap<string, string>;
  readonly observedPageSizes?: ReadonlyMap<string, Vec2>;
}

export interface ReferencePageObservation {
  readonly underlayId: string;
  readonly digest: string;
  readonly pageSize: Vec2;
}

export interface ReferenceAreaComponent {
  readonly underlay: DrawingUnderlay;
  readonly measurement: ReferenceMeasurement;
}

/** Multiple independently observed file pages, not an arbitrary source-provided aggregate. */
export function isPinnedPdfPage(underlay: DrawingUnderlay): boolean {
  const { source } = underlay;
  return source.format === "pdf" && Number.isInteger(source.page) && (source.page ?? 0) > 0 &&
    /^sha256:[a-f0-9]{64}$/.test(source.sourceDigest ?? "");
}

function sectionGeometry(row: ReferenceMeasurement): readonly ReferenceAreaRegion[] {
  return row.compoundArea?.regions.map((r) => ({ points: r.points, deductions: r.deductions.map((d) => d.points) })) ??
    [{ points: row.points, deductions: row.deduction ? [row.deduction.points] : [] }];
}

/** Two distinct registered pages of one pinned PDF. A page-only preview hash is not a document revision. */
export function samePdfRevisionAcrossPages(a: DrawingUnderlay, b: DrawingUnderlay): boolean {
  const x = a.source, y = b.source;
  return a.id !== b.id && x.format === "pdf" && y.format === "pdf" && x.provider === y.provider && x.ref === y.ref &&
    x.page !== undefined && y.page !== undefined && x.page !== y.page &&
    x.sourceDigest !== undefined && /^sha256:[a-f0-9]{64}$/.test(x.sourceDigest) && x.sourceDigest === y.sourceDigest;
}

export function crossPageSection(underlay: DrawingUnderlay, row: ReferenceMeasurement): CrossPageReferenceAreaSection | string {
  if (row.kind !== "area" || row.crossPageArea || row.review !== "accepted" || !underlay.calibration ||
      referenceMeasurementStatus(underlay, row, row.source.sourceDigest) !== "accepted" ||
      canonicalJson(underlay.calibration) !== canonicalJson(row.calibration)) return "Choose a current, accepted single-page area on each page.";
  const measured = measureReferenceCompoundArea(sectionGeometry(row), row.pageSize, row.calibration.mmPerUnit);
  if (typeof measured === "string") return measured;
  if (row.quantity.kind !== "area" || !Number.isFinite(row.quantity.value) ||
      Math.abs(measured.net.value - row.quantity.value) > Math.max(1e-12, measured.net.value * 1e-12)) return "A saved area no longer agrees with its outlines.";
  return { ...measured, underlayId: underlay.id, measurementId: row.id, source: row.source, calibration: row.calibration, pageSize: row.pageSize };
}

/** Compose two accepted page areas. It does not align, union or subtract geometry across pages. */
export function measureCrossPageReferenceArea(
  first: DrawingUnderlay, firstRow: ReferenceMeasurement, second: DrawingUnderlay, secondRow: ReferenceMeasurement,
): CrossPageReferenceArea | string {
  if (!samePdfRevisionAcrossPages(first, second)) return "Choose two distinct pages pinned to the same PDF file revision.";
  const a = crossPageSection(first, firstRow);
  if (typeof a === "string") return a;
  const b = crossPageSection(second, secondRow);
  if (typeof b === "string") return b;
  const gross = a.gross.value + b.gross.value, excluded = a.excluded.value + b.excluded.value, net = a.net.value + b.net.value;
  if (![gross, excluded, net].every(Number.isFinite) || net <= 0) return "The two pages do not give a measurable total.";
  return { gross: measure("area", gross, "m2"), excluded: measure("area", excluded, "m2"), net: measure("area", net, "m2"), sections: [a, b] };
}

/**
 * Separate scopes are explicitly additive, without a spatial deduplication
 * claim. An aligned union uses only individually reviewed two-point placements
 * on one model level and measures every gross and filled outline in that frame.
 */
export function measureCrossSourceReferenceArea(
  components: readonly ReferenceAreaComponent[], mode: CrossSourceAreaMode, registration?: CrossSourceAreaRegistration,
): CrossPageReferenceArea | string {
  if (components.length < 2 || components.length > CROSS_SOURCE_REFERENCE_MAX_PAGES) return "Choose two to twelve registered PDF pages.";
  if (mode !== "separate_scope" && mode !== "aligned_union") return "Choose how the page areas will be combined.";
  const seenPages = new Set<string>(), seenUnderlays = new Set<string>(), revisions = new Map<string, string>();
  const checked: CrossPageReferenceAreaSection[] = [];
  for (const { underlay, measurement } of components) {
    if (!isPinnedPdfPage(underlay)) return "Every area needs a saved page and the full pinned PDF file digest.";
    const identity = canonicalJson([underlay.source.provider, underlay.source.ref]);
    const digest = underlay.source.sourceDigest!;
    if (revisions.has(identity) && revisions.get(identity) !== digest) return "Do not combine revisions of the same PDF.";
    revisions.set(identity, digest);
    const page = canonicalJson([digest, underlay.source.page]);
    if (seenUnderlays.has(underlay.id) || seenPages.has(page)) return "Include each physical PDF page only once, even if it is placed or named twice.";
    seenUnderlays.add(underlay.id);
    seenPages.add(page);
    const section = crossPageSection(underlay, measurement);
    if (typeof section === "string") return section;
    checked.push(section);
  }
  const sections = checked as [CrossPageReferenceAreaSection, CrossPageReferenceAreaSection, ...CrossPageReferenceAreaSection[]];
  const area = (m2: number) => measure("area", m2, "m2");
  const summedNet = checked.reduce((sum, section) => sum + section.net.value, 0);
  if (mode === "separate_scope") {
    if (registration) return "Shared registration controls belong only to an aligned union.";
    const gross = checked.reduce((sum, section) => sum + section.gross.value, 0);
    const excluded = checked.reduce((sum, section) => sum + section.excluded.value, 0);
    if (![gross, excluded, summedNet].every(Number.isFinite) || !(summedNet > 0)) return "The selected outlines do not give a measurable total.";
    return { mode, sections, gross: area(gross), excluded: area(excluded), net: area(summedNet) };
  }

  const registered = checkReferenceRegistration(components.map(({ underlay, measurement }) => ({
    underlayId: underlay.id, levelId: underlay.levelId, calibration: measurement.calibration, pageSize: measurement.pageSize,
  })), registration);
  if (typeof registered === "string" || !registration) return typeof registered === "string" ? registered : "No shared controls were supplied.";
  const origin = sections[0].calibration.modelOrigin;
  const regions = checked.flatMap(({ calibration, regions }) => {
    const recentered = { ...calibration, modelOrigin: { x: calibration.modelOrigin.x - origin.x, y: calibration.modelOrigin.y - origin.y } };
    const toPlane = (page: Vec2) => sourceToModel(recentered, page);
    return regions.map((region) => ({ points: region.points.map(toPlane), deductions: region.deductions.map((hole) => hole.points.map(toPlane)) }));
  });
  const result = unionOfRegisteredAreas(regions);
  if (!result) return "The registered outlines are too complex or their aligned union could not be measured.";
  const net = result.net / 1e6;
  if (net > summedNet + Math.max(1e-10, summedNet * 1e-9)) return "The aligned union does not agree with the source areas.";
  return {
    mode, sections, gross: area(result.gross / 1e6), excluded: area((result.gross - result.net) / 1e6), net: area(net),
    alignment: { levelId: registered.levelId, registration, worstResidual: measure("length", registered.worstResidual, "mm"), overlapRemoved: area(Math.max(0, summedNet - net)) },
  };
}

/** Verify authored controls against saved placements without fitting a transform. */
export function checkReferenceRegistration(pages: readonly {
  readonly underlayId: string; readonly levelId: DrawingUnderlay["levelId"];
  readonly calibration: CrossPageReferenceAreaSection["calibration"]; readonly pageSize: Vec2;
}[], registration?: CrossSourceAreaRegistration) {
  const levelId = pages[0]?.levelId;
  if (!levelId || pages.some((page) => page.levelId !== levelId || page.calibration.method !== "two_points"))
    return "Registration needs two-point placement of every page on the same saved model level.";
  if (!registration || registration.pages.length !== pages.length || !Number.isFinite(registration.toleranceMm) ||
      registration.toleranceMm < 0 || registration.toleranceMm > 25)
    return "Provide two shared model control points, corresponding points on every page, and a tolerance of up to 25 mm.";
  const [a, b] = registration.modelAnchors;
  const span = Math.hypot(a.x - b.x, a.y - b.y);
  if (!Number.isFinite(span) || span <= Math.max(1, registration.toleranceMm * 4)) return "Pick two well-separated shared controls.";
  const controls = new Map(registration.pages.map(({ underlayId, points }) => [underlayId, points]));
  let worstResidual = 0;
  for (const section of pages) {
    const points = controls.get(section.underlayId);
    if (!points || Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y) <= 1e-9)
      return "Every page needs two distinct corresponding points.";
    for (const [i, point] of points.entries()) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 ||
          point.x > section.pageSize.x || point.y > section.pageSize.y) return "Keep both registered controls on their saved page.";
      const observed = sourceToModel(section.calibration, point), required = registration.modelAnchors[i]!;
      const residual = Math.hypot(observed.x - required.x, observed.y - required.y);
      if (!Number.isFinite(residual) || residual > registration.toleranceMm)
        return "At least one page misses the shared controls. Correct its placement before comparing the pages.";
      worstResidual = Math.max(worstResidual, residual);
    }
  }
  return { levelId, worstResidual };
}

export function referencePagesMatch(
  sections: CrossPageReferenceArea["sections"], observations: readonly ReferencePageObservation[],
): boolean {
  return observations.length === sections.length && sections.every((section) => observations.some((seen) =>
    seen.underlayId === section.underlayId && seen.digest === section.source.sourceDigest &&
    seen.pageSize.x === section.pageSize.x && seen.pageSize.y === section.pageSize.y));
}

/** Current bytes are checked separately from the model's pin. No observation means no verified acceptance. */
export function referenceMeasurementStatus(underlay: DrawingUnderlay, row: ReferenceMeasurement, observedDigest?: string, crossPage?: CrossPageReferenceObservations): ReferenceMeasurementStatus {
  if (row.review === "omitted") return "omitted";
  if (row.crossPageArea) {
    if (!crossPage) return row.review === "accepted" ? "unverified" : "pending";
    const stored = row.crossPageArea;
    const [first, second] = stored.sections;
    if (first.underlayId !== underlay.id) return "stale";
    if (!stored.mode) {
      const other = crossPage.getUnderlay(second.underlayId);
      if (!other || stored.sections.length !== 2 || !samePdfRevisionAcrossPages(underlay, other)) return "stale";
    }
    let unverified = false;
    const components: ReferenceAreaComponent[] = [];
    for (const section of stored.sections) {
      const current = section === first ? underlay : crossPage.getUnderlay(section.underlayId);
      if (!current) return "stale";
      const component = current.referenceMeasurements?.find((r) => r.id === section.measurementId);
      const digest = crossPage.observedDigests?.get(current.id);
      const size = crossPage.observedPageSizes?.get(current.id);
      if (size && (size.x !== section.pageSize.x || size.y !== section.pageSize.y)) return "stale";
      if (!component || component.crossPageArea || component.review !== "accepted" ||
          referenceMeasurementStatus(current, component, digest) === "stale" ||
          canonicalJson(current.calibration ?? null) !== canonicalJson(section.calibration) ||
          canonicalJson(component.source) !== canonicalJson(section.source) ||
          component.pageSize.x !== section.pageSize.x || component.pageSize.y !== section.pageSize.y) return "stale";
      if (digest === undefined || size === undefined) unverified = true;
      if (stored.mode) components.push({ underlay: current, measurement: component });
    }
    if (stored.mode) {
      const current = measureCrossSourceReferenceArea(components, stored.mode, stored.alignment?.registration);
      const sameArea = (a: Measure, b: Measure) => a.kind === b.kind &&
        Math.abs(a.value - b.value) <= Math.max(1e-10, Math.abs(b.value) * 1e-9);
      if (typeof current === "string" || canonicalJson(current.sections) !== canonicalJson(stored.sections) ||
          !sameArea(current.net, row.quantity) || !sameArea(current.net, stored.net) ||
          !sameArea(current.gross, stored.gross) || !sameArea(current.excluded, stored.excluded) ||
          current.alignment?.levelId !== stored.alignment?.levelId ||
          (current.alignment && stored.alignment && (!sameArea(current.alignment.overlapRemoved, stored.alignment.overlapRemoved) ||
            !sameArea(current.alignment.worstResidual, stored.alignment.worstResidual)))) return "stale";
    }
    return row.review === "accepted" && unverified ? "unverified" : row.review;
  }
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
