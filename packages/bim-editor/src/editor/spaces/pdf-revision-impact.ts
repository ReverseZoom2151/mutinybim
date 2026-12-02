import { pointInPolygon, REFERENCE_MEASUREMENT_MAX_POINTS, type DrawingUnderlay, type ReferenceMeasurement, type Vec2 } from '@permitzip/bim-kernel'
import { onPdfPage, pdfRevisionKey, type PdfRigidAlignment } from './pdf-revision-pair'

export const MAX_PDF_CHANGE_REGIONS = 8
const MAX_UNDERLAYS = 1024
const MAX_INSPECTED_ROWS = 4000
const MAX_REVIEW_ROWS = 200

/** Rectangles are user-marked on the later page, in PDF points from its lower left. */
export interface PdfChangeRegion { readonly min: Vec2; readonly max: Vec2 }

export function pdfChangeRegion(a: Vec2, b: Vec2, page: Vec2): PdfChangeRegion | undefined {
  if (!onPdfPage(a, page) || !onPdfPage(b, page) || Math.abs(a.x - b.x) < 1 || Math.abs(a.y - b.y) < 1) return
  return {
    min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) },
    max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) },
  }
}

type ImpactRow = {
  readonly underlayId: string
  readonly measurementId: string
  readonly label: string
  readonly kind: ReferenceMeasurement['kind']
} & (
  { readonly status: 'fresh-review'; readonly regions: readonly number[] } |
  { readonly status: 'no-marked-overlap' } |
  { readonly status: 'not-checked'; readonly reason: 'saved-geometry' | 'outside-later-page' }
)

export interface PdfImpactReview {
  readonly status: 'review'
  readonly rows: readonly ImpactRow[]
  readonly limited: boolean
  readonly marginPt: number
}

type RevisionImpact = { readonly status: 'not-checked' } | PdfImpactReview

function movedToLater(p: Vec2, { cos, sin, translation }: PdfRigidAlignment): Vec2 {
  const x = p.x - translation.x, y = p.y - translation.y
  return { x: cos * x + sin * y, y: -sin * x + cos * y }
}

function padded(region: PdfChangeRegion, margin: number): PdfChangeRegion {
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

function overlaps(points: readonly Vec2[], kind: ReferenceMeasurement['kind'], region: PdfChangeRegion): boolean {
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

/** Classifies geometry against only the submitted marks, never certifies unchanged quantities. */
export function reviewPdfRevisionImpact(input: {
  readonly underlays: readonly DrawingUnderlay[]
  readonly earlierKey: string
  readonly earlierSize: Vec2
  readonly laterSize: Vec2
  /** Supplied only after explicit approval of the previewed two-anchor alignment. */
  readonly alignment?: PdfRigidAlignment
  readonly regions: readonly PdfChangeRegion[]
}): RevisionImpact {
  const { underlays, earlierKey, earlierSize, laterSize, alignment, regions } = input
  if (!alignment || regions.length === 0 || regions.length > MAX_PDF_CHANGE_REGIONS ||
      ![alignment.cos, alignment.sin, alignment.translation.x, alignment.translation.y, alignment.secondAnchorResidual].every(Number.isFinite) ||
      alignment.secondAnchorResidual < 0 || Math.abs(Math.hypot(alignment.cos, alignment.sin) - 1) > 1e-9 ||
      regions.some((r) => r.min.x >= r.max.x || r.min.y >= r.max.y || !pdfChangeRegion(r.min, r.max, laterSize))) return { status: 'not-checked' }

  // Count contacts and small fit deviations conservatively. This is a matching
  // margin, not an estimate of all positioning error elsewhere on the page.
  const marginPt = Math.max(0.5, alignment.secondAnchorResidual)
  const boundaries = regions.map((r) => padded(r, marginPt))
  const rows: ImpactRow[] = []
  let scannedRows = 0
  let limited = underlays.length > MAX_UNDERLAYS
  scan: for (const underlay of underlays.slice(0, MAX_UNDERLAYS)) {
    for (const measurement of underlay.referenceMeasurements ?? []) {
      if (++scannedRows > MAX_INSPECTED_ROWS) { limited = true; break scan }
      if (measurement.review !== 'accepted' || pdfRevisionKey(measurement.source) !== earlierKey) continue
      if (rows.length === MAX_REVIEW_ROWS) { limited = true; break scan }
      const { id, label, kind, pageSize, points } = measurement
      const evidence = { underlayId: underlay.id, measurementId: id, label, kind }
      const minimum = kind === 'count' ? 1 : kind === 'length' ? 2 : 3
      if (pageSize.x !== earlierSize.x || pageSize.y !== earlierSize.y ||
          points.length < minimum || points.length > REFERENCE_MEASUREMENT_MAX_POINTS || points.some((p) => !onPdfPage(p, pageSize))) {
        rows.push({ ...evidence, status: 'not-checked', reason: 'saved-geometry' })
        continue
      }
      const onLater = points.map((p) => movedToLater(p, alignment))
      const hits = boundaries.flatMap((boundary, i) => overlaps(onLater, kind, boundary) ? [i + 1] : [])
      if (hits.length) rows.push({ ...evidence, status: 'fresh-review', regions: hits })
      else if (onLater.some((p) => !onPdfPage(p, laterSize))) rows.push({ ...evidence, status: 'not-checked', reason: 'outside-later-page' })
      else rows.push({ ...evidence, status: 'no-marked-overlap' })
    }
  }
  return { status: 'review', rows, limited, marginPt }
}
