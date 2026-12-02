import { asElementId, type DrawingUnderlay, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import { alignPdfRevisionAnchors, pinnedPdfRevisions, revisionPairProblem, revisionSvgMatrix } from '../src/editor/spaces/pdf-revision-pair'

const pageSize = { x: 120, y: 100 }
const anchors = (a: [number, number], b: [number, number]) => ({ pageSize, anchors: [{ x: a[0], y: a[1] }, { x: b[0], y: b[1] }] })

it('aligns the later page to the earlier by a known 90° turn and translation', () => {
  const alignment = alignPdfRevisionAnchors(anchors([30, 40], [30, 80]), anchors([10, 20], [50, 20]))
  expect(alignment).toMatchObject({ cos: 0, sin: 1, angleDeg: 90, translation: { x: 50, y: 30 }, secondAnchorResidual: 0 })
  if (typeof alignment === 'string') throw new Error(alignment)
  expect(revisionSvgMatrix(alignment, 100, 100)).toEqual([0, -1, 1, 0, -50, 70])
})

it('reports a small disagreement at anchor two instead of adjusting scale', () => {
  const alignment = alignPdfRevisionAnchors(anchors([30, 40], [30, 80]), anchors([10, 20], [50.25, 20]))
  expect(alignment).toMatchObject({ secondAnchorResidual: 0.25, translation: { x: 50, y: 30 } })
})

it('refuses missing, degenerate, outside and incompatible spans', () => {
  const base = anchors([10, 10], [50, 10])
  expect(alignPdfRevisionAnchors(base, { ...base, anchors: base.anchors.slice(0, 1) })).toMatch(/two corresponding anchors/)
  expect(alignPdfRevisionAnchors(base, anchors([20, 20], [20, 20]))).toMatch(/at least 8 PDF points/)
  expect(alignPdfRevisionAnchors(base, anchors([10, 10], [140, 10]))).toMatch(/on their own verified page/)
  expect(alignPdfRevisionAnchors(base, anchors([10, 10], [90, 10]))).toMatch(/does not stretch/)
})

it('enumerates distinct current pins and saved, accepted historical pins without inferring identity from title or page', () => {
  const source = { format: 'pdf', name: 'Same title', ref: 'placed', provider: 'local', page: 1, sourceDigest: `sha256:${'a'.repeat(64)}` } as const
  const historical = { ...source, ref: 'historical', sourceDigest: `sha256:${'b'.repeat(64)}` }
  const measurement = {
    id: 'm', label: 'Saved', source: historical, pageSize, points: [{ x: 20, y: 30 }], kind: 'count', quantity: { kind: 'count', value: 1 }, review: 'accepted',
    calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 1, rotationDeg: 0, method: 'stated_scale' },
  } satisfies ReferenceMeasurement
  const underlay: DrawingUnderlay = { id: asElementId('u'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'), source, referenceMeasurements: [measurement] }
  const [a, b] = pinnedPdfRevisions([underlay, { ...underlay, id: asElementId('u2'), source: { ...source, sourceDigest: undefined } }])
  expect(a?.source).toEqual(source)
  expect(b?.source).toEqual(historical)
  expect(revisionPairProblem(a!, b!)).toBeUndefined()
  expect(revisionPairProblem(a!, a!)).toMatch(/different pinned revisions/)
  expect(revisionPairProblem(a!, { ...b!, source: { ...source, sourceDigest: `preview-sha256:${'b'.repeat(64)}` } })).toMatch(/different kinds of evidence/)
  const [, conflicting] = pinnedPdfRevisions([{ ...underlay, referenceMeasurements: [measurement, { ...measurement, id: 'm2', pageSize: { x: 121, y: 100 } }] }])
  expect(revisionPairProblem(a!, conflicting!)).toMatch(/conflicting saved page sizes/)
})
