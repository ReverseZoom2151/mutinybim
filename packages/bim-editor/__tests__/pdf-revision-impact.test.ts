import { asElementId, measureReferenceCompoundArea, measureReferencePoints, type DrawingUnderlay, type ReferenceMeasurement, type Vec2 } from '@permitzip/bim-kernel'
import { pdfChangeRegion, reviewPdfRevisionImpact } from '../src/editor/spaces/pdf-revision-impact'
import { alignPdfRevisionAnchors, pdfRevisionKey } from '../src/editor/spaces/pdf-revision-pair'

const page = { x: 120, y: 100 }
const source = { format: 'pdf', page: 1, provider: 'local', ref: 'placed', name: 'Plan.pdf', sourceDigest: `sha256:${'a'.repeat(64)}` } as const
const alignment = alignPdfRevisionAnchors({ pageSize: page, anchors: [{ x: 30, y: 40 }, { x: 30, y: 80 }] },
  { pageSize: page, anchors: [{ x: 10, y: 20 }, { x: 50, y: 20 }] })
if (typeof alignment === 'string') throw new Error(alignment)
const change = { min: { x: 25, y: 18 }, max: { x: 35, y: 22 } }
const old = (x: number, y: number): Vec2 => ({ x: 50 - y, y: x + 30 })

function row(id: string, kind: ReferenceMeasurement['kind'], points: readonly Vec2[]): ReferenceMeasurement {
  const measured = measureReferencePoints(kind, points, page, 50)
  return {
    id, kind, points, source, label: id, review: 'accepted', pageSize: page, quantity: typeof measured === 'string' ? { kind: 'count', value: 1 } : measured,
    calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 50, rotationDeg: 0, method: 'two_points' },
  }
}

function underlay(referenceMeasurements: readonly ReferenceMeasurement[]): DrawingUnderlay {
  return { id: asElementId('u'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
    source: { ...source, sourceDigest: `sha256:${'b'.repeat(64)}` }, referenceMeasurements }
}

const setup = { earlierKey: pdfRevisionKey(source), earlierSize: page, laterSize: page, alignment, regions: [change] }

it('matches only accepted rows on the exact earlier revision, with a known translation and rotation', () => {
  const repeat = row('count', 'count', [old(30, 20)])
  const model = Object.freeze(underlay([
    repeat,
    { ...repeat, id: 'later-page', source: { ...source, sourceDigest: `sha256:${'b'.repeat(64)}` } },
    { ...repeat, id: 'similar-name', source: { ...source, ref: 'other' } },
    { ...repeat, id: 'other-page', source: { ...source, page: 2 } },
    { ...repeat, id: 'other-provider', source: { ...source, provider: 'unknown' } },
    { ...repeat, id: 'pending', review: 'pending' },
    { ...repeat, id: 'omitted', review: 'omitted' },
  ]))
  const before = JSON.stringify(model)
  expect(reviewPdfRevisionImpact({ ...setup, underlays: [model] })).toMatchObject({
    status: 'review', limited: false, rows: [{ measurementId: 'count', status: 'fresh-review', regions: [1] }],
  })
  expect(JSON.stringify(model)).toBe(before)
})

it('tests crossing segments and area interiors, not just vertices or a drawing bounding box', () => {
  const area = [old(5, 12), old(45, 12), old(45, 32), old(5, 32)]
  const concave = [old(5, 5), old(50, 5), old(50, 30), old(41, 30), old(41, 12), old(5, 12)]
  const through = [old(15, 20), old(50, 20)]
  const rows = [
    row('edge', 'length', through), row('inside', 'area', area), row('notch', 'area', concave),
    row('individual', 'count', through), row('contact', 'length', [old(25, 16), old(25, 18)]),
  ]
  expect(reviewPdfRevisionImpact({ ...setup, underlays: [underlay(rows)] })).toMatchObject({
    rows: [
      { measurementId: 'edge', status: 'fresh-review', regions: [1] },
      { measurementId: 'inside', status: 'fresh-review', regions: [1] },
      { measurementId: 'notch', status: 'no-marked-overlap' },
      { measurementId: 'individual', status: 'no-marked-overlap' },
      { measurementId: 'contact', status: 'fresh-review', regions: [1] },
    ],
  })
})

it('leaves unplaceable, out-of-page and unapproved evidence not checked', () => {
  const rows = [
    row('outside', 'length', [old(-15, 10), old(20, 10)]),
    { ...row('bad-dimensions', 'count', [old(30, 20)]), pageSize: { x: 121, y: 100 } },
    row('partial-with-hit', 'length', [old(-15, 20), old(40, 20)]),
  ]
  const underlays = [underlay(rows)]
  expect(reviewPdfRevisionImpact({ ...setup, underlays, alignment: undefined })).toEqual({ status: 'not-checked' })
  expect(reviewPdfRevisionImpact({ ...setup, underlays, regions: [] })).toEqual({ status: 'not-checked' })
  expect(reviewPdfRevisionImpact({ ...setup, underlays, regions: [{ min: change.max, max: change.min }] })).toEqual({ status: 'not-checked' })
  expect(reviewPdfRevisionImpact({ ...setup, underlays })).toMatchObject({ rows: [
    { measurementId: 'outside', status: 'not-checked', reason: 'outside-later-page' },
    { measurementId: 'bad-dimensions', status: 'not-checked', reason: 'saved-geometry' },
    { measurementId: 'partial-with-hit', status: 'fresh-review', regions: [1] },
  ] })
})

it('does not judge missing compound or deducted contours by their primary outline alone', () => {
  const area = row('area', 'area', [old(5, 5), old(10, 5), old(10, 10), old(5, 10)])
  const withHole = { ...area, id: 'hole', deduction: { points: [], gross: area.quantity, excluded: area.quantity } }
  const withRegions = { ...area, id: 'regions', compoundArea: { regions: [], gross: area.quantity, excluded: area.quantity, net: area.quantity } }
  expect(reviewPdfRevisionImpact({ ...setup, underlays: [underlay([withHole, withRegions])] })).toMatchObject({
    rows: [
      { measurementId: 'hole', status: 'not-checked', reason: 'area-contours' },
      { measurementId: 'regions', status: 'not-checked', reason: 'area-contours' },
    ],
  })
})

it('checks every rotated region and deduction, distinguishes contact from a mark wholly in a hole, and never clears the evidence', () => {
  const box = (x0: number, y0: number, x1: number, y1: number) => [old(x0, y0), old(x1, y0), old(x1, y1), old(x0, y1)]
  const regions = [
    { points: box(8, 10, 35, 30), deductions: [box(12, 14, 19, 19), box(24, 20, 28, 26)] },
    { points: box(48, 27, 65, 46), deductions: [box(52, 30, 58, 35)] },
  ]
  const compoundArea = measureReferenceCompoundArea(regions, page, 50)
  if (typeof compoundArea === 'string') throw new Error(compoundArea)
  const area = { ...row('compound', 'area', regions[0]!.points), quantity: compoundArea.net, compoundArea }
  const input = { ...setup, underlays: [underlay([area])] }
  expect(reviewPdfRevisionImpact({ ...input, regions: [
    { min: { x: 14, y: 15 }, max: { x: 16, y: 17 } }, // Wholly inside the first deduction
    { min: { x: 27, y: 22 }, max: { x: 30, y: 24 } }, // Touches the second deduction
    { min: { x: 56, y: 31 }, max: { x: 61, y: 33 } }, // Touches a deduction in region 2
    { min: { x: 60, y: 36 }, max: { x: 64, y: 42 } }, // Entirely within material in region 2
  ] })).toMatchObject({ rows: [{ measurementId: 'compound', status: 'fresh-review', regions: [2, 3, 4] }] })
  expect(reviewPdfRevisionImpact({ ...input, regions: [
    { min: { x: 14, y: 15 }, max: { x: 16, y: 17 } },
  ] })).toMatchObject({ rows: [{ measurementId: 'compound', status: 'no-marked-overlap' }] })
  expect(reviewPdfRevisionImpact({ ...input, laterSize: { x: 60, y: 100 }, regions: [
    { min: { x: 14, y: 15 }, max: { x: 16, y: 17 } },
  ] })).toMatchObject({ rows: [{ measurementId: 'compound', status: 'not-checked', reason: 'area-contours' }] })
})

it('normalizes valid corner picks, rejects narrow or off-page picks, and discloses a partial scan', () => {
  expect(pdfChangeRegion(change.max, change.min, page)).toEqual(change)
  expect(pdfChangeRegion({ x: -1, y: 10 }, change.max, page)).toBeUndefined()
  expect(pdfChangeRegion({ x: 35, y: 10 }, change.max, page)).toBeUndefined()
  const rows = Array.from({ length: 201 }, (_, i) => row(String(i), 'count', [old(30, 20)]))
  const result = reviewPdfRevisionImpact({ ...setup, underlays: [underlay(rows)] })
  expect(result).toMatchObject({ status: 'review', limited: true })
  expect(result.status === 'review' && result.rows).toHaveLength(200)
})

it('retains a very small known crossing and distinguishes multiple region indexes', () => {
  const large = { x: 1e8, y: 1e8 }
  const straight = { cos: 1, sin: 0, angleDeg: 0, translation: { x: 0, y: 0 }, secondAnchorResidual: 0 }
  const thin = { min: { x: 4e7, y: 10 }, max: { x: 4e7 + 1, y: 11 } }
  const miss = { min: { x: 4e7, y: 15 }, max: { x: 4e7 + 1, y: 16 } }
  const geometry = { ...row('long', 'length', [{ x: 1, y: 10 }, { x: 1e8 - 1, y: 10 }]), pageSize: large }
  const input = { ...setup, earlierSize: large, laterSize: large, alignment: straight, underlays: [underlay([geometry])] }
  expect(reviewPdfRevisionImpact({ ...input, regions: [miss, thin] })).toMatchObject({
    rows: [{ measurementId: 'long', status: 'fresh-review', regions: [2] }],
  })
  expect(reviewPdfRevisionImpact({ ...input, regions: Array.from({ length: 9 }, () => thin) })).toEqual({ status: 'not-checked' })
})
