import type { Vec2 } from '@permitzip/bim-kernel'
import { checkSheetSeam, secondPointInFirst, SHEET_SEAM_ANCHOR_CLEARANCE_PT, SHEET_SEAM_TOLERANCE_PT } from './pdf-adjacent-seam'
import { alignPdfRevisionAnchors, onPdfPage, type PdfRigidAlignment } from './pdf-revision-pair'

export type CorrespondenceStatement = 'same_landmark' | 'earlier_absence_reviewed' | 'possible_duplicate' | 'unresolved'

export interface CorrespondenceDraft {
  readonly name: string
  readonly statement: CorrespondenceStatement
  readonly earlier?: Vec2
  readonly later?: Vec2
  readonly region?: { readonly min: Vec2; readonly max: Vec2 }
}

interface ReviewPage {
  readonly pageSize: Vec2
  readonly anchors: readonly Vec2[]
  readonly seam?: Vec2
}

type IndeterminateReason = 'unchecked_alignment' | 'scope_outside_common_view' | 'missing_landmark' | 'unresolved_correspondence'
  | 'landmark_outside_scope' | 'landmark_reuses_alignment_control' | 'displacement_near_tolerance' | 'possible_duplicate' | 'control_on_fit_line'

export type CorrespondenceOutcome =
  | { readonly state: 'indeterminate'; readonly reason: IndeterminateReason; readonly displacementPt?: number; readonly residualPt?: number }
  | { readonly state: 'new'; readonly laterInEarlier: Vec2 }
  | { readonly state: 'unchanged' | 'moved'; readonly laterInEarlier: Vec2; readonly displacementPt: number; readonly residualPt: number }

const indeterminate = (reason: IndeterminateReason): CorrespondenceOutcome => ({ state: 'indeterminate', reason })

function inverse(point: Vec2, fit: PdfRigidAlignment): Vec2 {
  const x = point.x - fit.translation.x, y = point.y - fit.translation.y
  return { x: fit.cos * x + fit.sin * y, y: -fit.sin * x + fit.cos * y }
}

function offFitLine({ anchors, seam }: ReviewPage): boolean {
  const [a, b] = anchors
  if (!a || !b || !seam) return false
  const x = b.x - a.x, y = b.y - a.y
  return Math.abs(x * (seam.y - a.y) - y * (seam.x - a.x)) / Math.hypot(x, y) >= SHEET_SEAM_ANCHOR_CLEARANCE_PT
}

/** Review of one named location only. The human supplies correspondence or a scoped absence. */
export function reviewPdfRevisionCorrespondence(earlier: ReviewPage, later: ReviewPage, draft: CorrespondenceDraft): CorrespondenceOutcome {
  const fit = alignPdfRevisionAnchors(earlier, later)
  if (typeof fit === 'string') return indeterminate('unchecked_alignment')
  const check = checkSheetSeam(earlier, later, fit)
  if (check.status !== 'within-tolerance' || fit.secondAnchorResidual > SHEET_SEAM_TOLERANCE_PT) return indeterminate('unchecked_alignment')
  if (!offFitLine(earlier) || !offFitLine(later)) return indeterminate('control_on_fit_line')
  const residualPt = Math.max(check.offsetPt, fit.secondAnchorResidual)
  if (!draft.region || !(draft.region.max.x > draft.region.min.x && draft.region.max.y > draft.region.min.y)) return indeterminate('scope_outside_common_view')
  const region = draft.region
  const corners = [region.min, { x: region.min.x, y: region.max.y }, region.max, { x: region.max.x, y: region.min.y }]
  if (corners.some((point) => !onPdfPage(point, earlier.pageSize) || !onPdfPage(inverse(point, fit), later.pageSize))) {
    return indeterminate('scope_outside_common_view')
  }
  function contains(point: Vec2, clearance = 0) {
    return region.min.x + clearance <= point.x && point.x <= region.max.x - clearance
      && region.min.y + clearance <= point.y && point.y <= region.max.y - clearance
  }
  function reusesControl(point: Vec2, page: ReviewPage) {
    return [...page.anchors, ...(page.seam ? [page.seam] : [])].some((anchor) =>
      Math.hypot(anchor.x - point.x, anchor.y - point.y) < SHEET_SEAM_ANCHOR_CLEARANCE_PT)
  }
  if (draft.statement === 'unresolved') return indeterminate('unresolved_correspondence')
  if (draft.statement === 'possible_duplicate') return indeterminate('possible_duplicate')
  if (!draft.name.trim() || !draft.later || (draft.statement === 'same_landmark' && !draft.earlier)) return indeterminate('missing_landmark')
  const laterInEarlier = secondPointInFirst(draft.later, fit)
  if (!onPdfPage(draft.later, later.pageSize) || !contains(laterInEarlier, residualPt)) return indeterminate('landmark_outside_scope')
  if (reusesControl(draft.later, later)) return indeterminate('landmark_reuses_alignment_control')
  if (draft.statement === 'earlier_absence_reviewed') {
    return draft.earlier ? indeterminate('unresolved_correspondence') : { state: 'new', laterInEarlier }
  }
  const p = draft.earlier!
  if (!onPdfPage(p, earlier.pageSize) || !contains(p)) return indeterminate('landmark_outside_scope')
  if (reusesControl(p, earlier)) return indeterminate('landmark_reuses_alignment_control')
  const displacementPt = Math.hypot(laterInEarlier.x - p.x, laterInEarlier.y - p.y)
  if (displacementPt + residualPt <= SHEET_SEAM_TOLERANCE_PT) return { state: 'unchanged', displacementPt, residualPt, laterInEarlier }
  if (displacementPt - residualPt > SHEET_SEAM_TOLERANCE_PT) return { state: 'moved', displacementPt, residualPt, laterInEarlier }
  return { state: 'indeterminate', reason: 'displacement_near_tolerance', displacementPt, residualPt }
}
