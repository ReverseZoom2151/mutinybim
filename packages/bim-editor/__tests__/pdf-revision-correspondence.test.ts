import { reviewPdfRevisionCorrespondence, type CorrespondenceDraft } from '../src/editor/spaces/pdf-revision-correspondence'

const pageSize = { x: 120, y: 100 }
const anchors = [{ x: 20, y: 50 }, { x: 90, y: 50 }]
const earlier = { pageSize, anchors, seam: { x: 50, y: 80 } }
const manual: CorrespondenceDraft = {
  name: 'Opening edge', statement: 'same_landmark', earlier: { x: 40, y: 30 }, later: { x: 40, y: 30 },
  region: { min: { x: 25, y: 15 }, max: { x: 85, y: 45 } },
}

it('holds a mirrored revision indeterminate even though both fit anchors match exactly', () => {
  expect(reviewPdfRevisionCorrespondence(earlier, { pageSize, anchors, seam: { x: 50, y: 20 } },
    { ...manual, later: { x: 40, y: 70 } })).toEqual({ state: 'indeterminate', reason: 'unchecked_alignment' })
})

it('cannot disambiguate reflection from a collinear control even at zero residual', () => {
  const collinear = { ...earlier, seam: { x: 50, y: 50 } }
  expect(reviewPdfRevisionCorrespondence(collinear, collinear, manual)).toEqual({ state: 'indeterminate', reason: 'control_on_fit_line' })
})

it('projects both the common region and reviewer points through a rigid rotated later page', () => {
  const first = { pageSize, anchors: [{ x: 30, y: 40 }, { x: 30, y: 80 }], seam: { x: 48, y: 65 } }
  const second = { pageSize, anchors: [{ x: 10, y: 20 }, { x: 50, y: 20 }], seam: { x: 35, y: 2 } }
  expect(reviewPdfRevisionCorrespondence(first, second, { ...manual, earlier: { x: 25, y: 60 }, later: { x: 30, y: 25 },
    region: { min: { x: 10, y: 30 }, max: { x: 40, y: 70 } } })).toEqual({ state: 'unchanged', residualPt: 0,
    displacementPt: 0, laterInEarlier: { x: 25, y: 60 } })
})

it('withholds displacements near tolerance and a new point too close to the scope edge', () => {
  const later = { ...earlier, seam: { x: 50.6, y: 80 } }
  expect(reviewPdfRevisionCorrespondence(earlier, later, { ...manual, later: { x: 41.1, y: 30 } })).toMatchObject({
    state: 'indeterminate', reason: 'displacement_near_tolerance',
  })
  expect(reviewPdfRevisionCorrespondence(earlier, later, { ...manual, statement: 'earlier_absence_reviewed', earlier: undefined,
    later: { x: 25.2, y: 30 } })).toEqual({ state: 'indeterminate', reason: 'landmark_outside_scope' })
})

it('does not count the held-out control as a reviewed landmark or contradictory evidence as new', () => {
  expect(reviewPdfRevisionCorrespondence(earlier, earlier, { ...manual, earlier: earlier.seam, later: earlier.seam,
    region: { min: { x: 40, y: 70 }, max: { x: 60, y: 90 } } })).toEqual({ state: 'indeterminate', reason: 'landmark_reuses_alignment_control' })
  expect(reviewPdfRevisionCorrespondence(earlier, earlier, { ...manual, statement: 'earlier_absence_reviewed' }))
    .toEqual({ state: 'indeterminate', reason: 'unresolved_correspondence' })
})
