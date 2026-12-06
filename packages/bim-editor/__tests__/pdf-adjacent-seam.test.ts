import { adjacentSheetOverlapPt2, adjacentSheetViewBox, composeAdjacentSheetAlignment, secondPointInFirst, checkSheetSeam } from '../src/editor/spaces/pdf-adjacent-seam'
import { alignPdfRevisionAnchors, pinnedPdfRevisions, revisionPairProblem } from '../src/editor/spaces/pdf-revision-pair'
import { asElementId, type DrawingUnderlay } from '@permitzip/bim-kernel'

const pageSize = { x: 120, y: 100 }
const a = { pageSize, anchors: [{ x: 100, y: 20 }, { x: 100, y: 70 }] }
const b = { pageSize, anchors: [{ x: 20, y: 20 }, { x: 20, y: 70 }] }
const alignment = alignPdfRevisionAnchors(a, b)

it('keeps the independent seam gap separate from the fit, including a boundary tolerance', () => {
  if (typeof alignment === 'string') throw new Error(alignment)
  expect(alignment).toMatchObject({ secondAnchorResidual: 0, translation: { x: 80, y: 0 } })
  expect(checkSheetSeam({ ...a, seam: { x: 105, y: 45 } }, { ...b, seam: { x: 26, y: 45 } }, alignment)).toEqual({
    status: 'within-tolerance', offsetPt: 1, secondInFirst: { x: 106, y: 45 },
  })
  expect(checkSheetSeam({ ...a, seam: { x: 105, y: 45 } }, { ...b, seam: { x: 28, y: 49 } }, alignment)).toEqual({
    status: 'mismatch', offsetPt: 5, secondInFirst: { x: 108, y: 49 },
  })
})

it('does not check absent, off-page or reused alignment geometry', () => {
  if (typeof alignment === 'string') throw new Error(alignment)
  expect(checkSheetSeam(a, b, alignment)).toEqual({ status: 'not-checked', reason: 'missing-points' })
  expect(checkSheetSeam({ ...a, seam: { x: 100, y: 20 } }, { ...b, seam: { x: 25, y: 45 } }, alignment)).toEqual({
    status: 'not-checked', reason: 'near-fit-points',
  })
  expect(checkSheetSeam({ ...a, seam: { x: 122, y: 45 } }, { ...b, seam: { x: 25, y: 45 } }, alignment)).toEqual({
    status: 'not-checked', reason: 'outside-page',
  })
})

it('contains the full extent of translated and rotated sheets, including negative SVG coordinates', () => {
  if (typeof alignment === 'string') throw new Error(alignment)
  expect(adjacentSheetViewBox(pageSize, pageSize, alignment)).toEqual([0, 0, 200, 100])
  const rotated = alignPdfRevisionAnchors({ pageSize, anchors: [{ x: 30, y: 40 }, { x: 30, y: 80 }] },
    { pageSize, anchors: [{ x: 10, y: 20 }, { x: 50, y: 20 }] })
  if (typeof rotated === 'string') throw new Error(rotated)
  expect(adjacentSheetViewBox(pageSize, pageSize, rotated)).toEqual([-50, -50, 170, 150])
  expect(checkSheetSeam({ pageSize, anchors: [{ x: 30, y: 40 }, { x: 30, y: 80 }], seam: { x: 20, y: 60 } },
    { pageSize, anchors: [{ x: 10, y: 20 }, { x: 50, y: 20 }], seam: { x: 30, y: 30 } }, rotated)).toMatchObject({ status: 'within-tolerance', offsetPt: 0 })
})

it('accepts distinct pages of one original in sheet mode, never the same page or two versions under one ref', () => {
  const base: DrawingUnderlay = { id: asElementId('a'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
    source: { format: 'pdf', page: 1, provider: 'local', ref: 'placed', name: 'Set.pdf', sourceDigest: `sha256:${'a'.repeat(64)}` } }
  const [first, second] = pinnedPdfRevisions([base, { ...base, id: asElementId('b'), source: { ...base.source, page: 2 } }])
  expect(revisionPairProblem(first!, second!, 'adjacent')).toBeUndefined()
  expect(revisionPairProblem(first!, second!)).toMatch(/two different pinned revisions/)
  expect(revisionPairProblem(first!, first!, 'adjacent')).toMatch(/two different pinned pages/)
  expect(revisionPairProblem(first!, { ...first!, source: { ...first!.source, ref: 'duplicate' } }, 'adjacent')).toMatch(/two different pinned pages/)
  expect(revisionPairProblem(first!, { ...second!, source: { ...second!.source, sourceDigest: `sha256:${'b'.repeat(64)}` } }, 'adjacent')).toMatch(/different versions/)
})

it('composes translation in the rotated middle frame and clips real paper overlap', () => {
  const rotate = { cos: 0, sin: 1, angleDeg: 90, translation: { x: 100, y: 0 }, secondAnchorResidual: 0 }
  const move = { cos: 1, sin: 0, angleDeg: 0, translation: { x: 40, y: 5 }, secondAnchorResidual: 0 }
  const composed = composeAdjacentSheetAlignment(rotate, move)
  expect(secondPointInFirst({ x: 0, y: 0 }, composed)).toEqual({ x: 95, y: 40 })
  expect(secondPointInFirst({ x: 1, y: 0 }, composed)).toEqual({ x: 95, y: 41 })
  expect(adjacentSheetOverlapPt2({ x: 90, y: 30 }, { x: 40, y: 20 }, rotate)).toBe(300)
  expect(adjacentSheetOverlapPt2({ x: 10, y: 10 }, { x: 40, y: 20 }, rotate)).toBe(0)
})
