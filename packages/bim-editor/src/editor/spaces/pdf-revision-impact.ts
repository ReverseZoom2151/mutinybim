import { measurePdfAreaOnLaterPage, movedToLater, padPdfChangeRegion, readSavedPdfArea, referenceAreaGeometryOverlapsChange, referenceGeometryOverlapsChange,
  REFERENCE_MEASUREMENT_MAX_POINTS, type DrawingUnderlay, type ReferenceMeasurement, type Vec2 } from '@permitzip/bim-kernel'
import { MAX_PDF_CHANGE_REGIONS, onPdfPage, pdfChangeRegion, type PdfChangeRegion, type PdfRigidAlignment } from '@permitzip/bim-kernel'
import { pdfRevisionKey } from './pdf-revision-pair'

export { MAX_PDF_CHANGE_REGIONS, pdfChangeRegion, type PdfChangeRegion } from '@permitzip/bim-kernel'

const MAX_UNDERLAYS = 1024
const MAX_INSPECTED_ROWS = 4000
const MAX_REVIEW_ROWS = 200

type ImpactRow = {
  readonly underlayId: string
  readonly measurementId: string
  readonly label: string
  readonly kind: ReferenceMeasurement['kind']
} & (
  { readonly status: 'fresh-review'; readonly regions: readonly number[] } |
  { readonly status: 'no-marked-overlap' } |
  { readonly status: 'not-checked'; readonly reason: 'saved-geometry' | 'outside-later-page' | 'area-contours' }
)

export interface PdfImpactReview {
  readonly status: 'review'
  readonly rows: readonly ImpactRow[]
  readonly limited: boolean
  readonly marginPt: number
}

type RevisionImpact = { readonly status: 'not-checked' } | PdfImpactReview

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
  const boundaries = regions.map((r) => padPdfChangeRegion(r, marginPt))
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
      if (!pageSize || pageSize.x !== earlierSize.x || pageSize.y !== earlierSize.y ||
          !Array.isArray(points) ||
          points.length < minimum || points.length > REFERENCE_MEASUREMENT_MAX_POINTS || points.some((p) => !onPdfPage(p, pageSize))) {
        rows.push({ ...evidence, status: 'not-checked', reason: 'saved-geometry' })
        continue
      }
      if (kind === 'area') {
        const area = readSavedPdfArea(measurement)
        const later = typeof area === 'string' ? area : measurePdfAreaOnLaterPage(area, alignment, laterSize, measurement.calibration.mmPerUnit)
        if (typeof later === 'string') rows.push({ ...evidence, status: 'not-checked', reason: 'area-contours' })
        else {
          const hits = boundaries.flatMap((boundary, i) => referenceAreaGeometryOverlapsChange(later.regions, boundary) ? [i + 1] : [])
          rows.push(hits.length ? { ...evidence, status: 'fresh-review', regions: hits } : { ...evidence, status: 'no-marked-overlap' })
        }
        continue
      }
      const onLater = points.map((p) => movedToLater(p, alignment))
      const hits = boundaries.flatMap((boundary, i) => referenceGeometryOverlapsChange(onLater, kind, boundary) ? [i + 1] : [])
      if (hits.length) rows.push({ ...evidence, status: 'fresh-review', regions: hits })
      else if (onLater.some((p) => !onPdfPage(p, laterSize))) rows.push({ ...evidence, status: 'not-checked', reason: 'outside-later-page' })
      else rows.push({ ...evidence, status: 'no-marked-overlap' })
    }
  }
  return { status: 'review', rows, limited, marginPt }
}
