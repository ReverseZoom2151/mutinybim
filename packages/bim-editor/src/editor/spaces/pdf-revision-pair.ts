import { REFERENCE_SOURCE_DIGEST, type DrawingUnderlay, type ReferenceMeasurement, type Vec2 } from '@permitzip/bim-kernel'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { readReferencePdf } from './reference-pdf'
import { underlayPageInfoFrom } from './use-underlays'

type Source = ReferenceMeasurement['source']
export type PdfPairMode = 'revision' | 'adjacent'
export interface PinnedPdfRevision {
  readonly key: string
  readonly source: Source
  readonly pageSize?: Vec2
  readonly conflictingDimensions?: true
}

function pinned(source: DrawingUnderlay['source']): source is Source {
  return source.format === 'pdf' && Boolean(source.ref) && Number.isInteger(source.page) && source.page! > 0 &&
    typeof source.sourceDigest === 'string' && REFERENCE_SOURCE_DIGEST.test(source.sourceDigest)
}

function sameSize(a: Vec2, b: Vec2): boolean {
  return a.x === b.x && a.y === b.y
}

export function pinnedPdfRevisions(underlays: readonly DrawingUnderlay[]): PinnedPdfRevision[] {
  const saved = new Map<string, PinnedPdfRevision>()
  function add(source: DrawingUnderlay['source'], pageSize?: Vec2) {
    if (!pinned(source)) return
    const key = JSON.stringify([source.provider, source.ref, source.page, source.sourceDigest])
    const existing = saved.get(key)
    if (!existing) saved.set(key, { key, source, pageSize })
    else if (!existing.pageSize && pageSize) saved.set(key, { ...existing, pageSize })
    else if (existing.pageSize && pageSize && !sameSize(existing.pageSize, pageSize)) saved.set(key, { ...existing, conflictingDimensions: true })
  }
  for (const underlay of underlays) {
    add(underlay.source)
    for (const row of underlay.referenceMeasurements ?? []) if (row.review === 'accepted') add(row.source, row.pageSize)
  }
  return [...saved.values()]
}

export function revisionPairProblem(earlier: PinnedPdfRevision, later: PinnedPdfRevision, mode: PdfPairMode = 'revision'): string | undefined {
  const a = earlier.source, b = later.source
  if (mode === 'adjacent') {
    if (a.page === b.page && (a.ref === b.ref || a.sourceDigest === b.sourceDigest))
      return 'Choose two different pinned pages. These choices do not establish two sheets.'
    if (a.ref === b.ref && a.sourceDigest.startsWith('sha256:') && b.sourceDigest.startsWith('sha256:') && a.sourceDigest !== b.sourceDigest)
      return 'These sheets pin different versions of the same PDF. Choose pages from the same version.'
  } else {
    if (a.sourceDigest === b.sourceDigest) return 'Choose two different pinned revisions. These choices do not establish two revisions.'
    if (a.ref === b.ref && a.page === b.page && a.sourceDigest.startsWith('sha256:') !== b.sourceDigest.startsWith('sha256:'))
      return 'These pins for the same page use different kinds of evidence. They do not establish two revisions.'
  }
  if (earlier.conflictingDimensions || later.conflictingDimensions) return 'A selected revision has conflicting saved page sizes. It cannot be placed reliably.'
  return undefined
}

export function pdfRevisionSourceReceipt({ format, provider, ref, page, name, sourceDigest }: Source): Source {
  return { format, provider, ref, page, name, sourceDigest }
}

export async function readPinnedPdfRevision(port: EditorDataHost['underlays'], projectId: string, revision: PinnedPdfRevision, signal: AbortSignal) {
  signal.throwIfAborted()
  const { source } = revision
  const found = await readReferencePdf(port, projectId, source, signal)
  signal.throwIfAborted()
  const pageSize = { x: found.info.width, y: found.info.height }
  function matches(info: typeof found.info) {
    return info.format === 'pdf' && info.fileId === source.ref && info.page === source.page &&
      sameSize(pageSize, { x: info.width, y: info.height })
  }
  if (!matches(found.info) || found.digest !== source.sourceDigest || !validSize(pageSize) ||
      (revision.pageSize && !sameSize(revision.pageSize, pageSize)))
    throw new Error('The available drawing does not match the saved revision, page and dimensions.')
  if (source.sourceDigest.startsWith('sha256:')) {
    const confirmed = await underlayPageInfoFrom(port, projectId, source.ref, source.page, true)
    signal.throwIfAborted()
    if (!matches(confirmed) || confirmed.sourceDigest !== source.sourceDigest)
      throw new Error('The drawing changed while its pinned preview was being verified.')
  }
  return { blob: found.blob, pageSize }
}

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

function validSize(page: Vec2): boolean {
  return [page.x, page.y].every((v) => Number.isFinite(v) && v > 0 && v <= 1e9)
}

export function onPdfPage(point: Vec2, page: Vec2): boolean {
  return validSize(page) && Number.isFinite(point.x) && Number.isFinite(point.y) &&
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

/** Apply the PDF y-up transform to the top-left, y-down page images in SVG. */
export function revisionSvgMatrix(alignment: PdfRigidAlignment, earlierHeight: number, laterHeight: number): readonly [number, number, number, number, number, number] {
  const { cos, sin, translation: t } = alignment
  return [cos, -sin, sin, cos, t.x - sin * laterHeight, earlierHeight - cos * laterHeight - t.y]
}
