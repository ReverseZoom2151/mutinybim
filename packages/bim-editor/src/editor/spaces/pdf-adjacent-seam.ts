import type { Vec2 } from '@permitzip/bim-kernel'
import { onPdfPage, revisionSvgMatrix, type PdfRigidAlignment } from './pdf-revision-pair'

export const SHEET_SEAM_TOLERANCE_PT = 1
export const SHEET_SEAM_ANCHOR_CLEARANCE_PT = 8

interface SeamPage {
  readonly pageSize: Vec2
  readonly anchors: readonly Vec2[]
  readonly seam?: Vec2
}

export type SheetSeamCheck =
  { readonly status: 'not-checked'; readonly reason: 'missing-points' | 'outside-page' | 'near-fit-points' } |
  { readonly status: 'within-tolerance' | 'mismatch'; readonly offsetPt: number; readonly secondInFirst: Vec2 }

export function secondPointInFirst(point: Vec2, alignment: PdfRigidAlignment): Vec2 {
  const { cos, sin, translation: t } = alignment
  return { x: cos * point.x - sin * point.y + t.x, y: sin * point.x + cos * point.y + t.y }
}

/** One independent corresponding feature, not a second fit and not a claim about the full seam. */
export function checkSheetSeam(first: SeamPage, second: SeamPage, alignment: PdfRigidAlignment): SheetSeamCheck {
  if (!first.seam || !second.seam) return { status: 'not-checked', reason: 'missing-points' }
  if (!onPdfPage(first.seam, first.pageSize) || !onPdfPage(second.seam, second.pageSize))
    return { status: 'not-checked', reason: 'outside-page' }
  const tooClose = ({ anchors, seam }: SeamPage) =>
    Boolean(seam && anchors.some((p) => Math.hypot(p.x - seam.x, p.y - seam.y) < SHEET_SEAM_ANCHOR_CLEARANCE_PT))
  if (tooClose(first) || tooClose(second)) return { status: 'not-checked', reason: 'near-fit-points' }
  const secondInFirst = secondPointInFirst(second.seam, alignment)
  const offsetPt = Math.hypot(secondInFirst.x - first.seam.x, secondInFirst.y - first.seam.y)
  return { status: offsetPt > SHEET_SEAM_TOLERANCE_PT ? 'mismatch' : 'within-tolerance', offsetPt, secondInFirst }
}

/** Enclose both actual page extents in the first sheet's SVG frame without cropping either page. */
export function adjacentSheetViewBox(first: Vec2, second: Vec2, alignment: PdfRigidAlignment): readonly [number, number, number, number] {
  const [a, b, c, d, x, y] = revisionSvgMatrix(alignment, first.y, second.y)
  const corners = [[0, 0], [second.x, 0], [second.x, second.y], [0, second.y]].map(([u, v]) =>
    ({ x: a * u! + c * v! + x, y: b * u! + d * v! + y }))
  const minX = Math.min(0, ...corners.map((p) => p.x)), minY = Math.min(0, ...corners.map((p) => p.y))
  const maxX = Math.max(first.x, ...corners.map((p) => p.x)), maxY = Math.max(first.y, ...corners.map((p) => p.y))
  return [minX, minY, maxX - minX, maxY - minY]
}
