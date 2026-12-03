import { validPdfPageSize, REFERENCE_SOURCE_DIGEST, type DrawingUnderlay, type PdfRigidAlignment, type ReferenceMeasurement, type Vec2 } from '@permitzip/bim-kernel'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { readReferencePdf } from './reference-pdf'
import { underlayPageInfoFrom } from './use-underlays'

export { alignPdfRevisionAnchors, onPdfPage, type PdfRigidAlignment } from '@permitzip/bim-kernel'

type Source = ReferenceMeasurement['source']

export function pdfRevisionKey(source: Source): string {
  return JSON.stringify([source.provider, source.ref, source.page, source.sourceDigest])
}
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
    const key = pdfRevisionKey(source)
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

export function revisionPairProblem(earlier: PinnedPdfRevision, later: PinnedPdfRevision): string | undefined {
  const a = earlier.source, b = later.source
  if (a.sourceDigest === b.sourceDigest) return 'Choose two different pinned revisions. These choices do not establish two revisions.'
  if (a.ref === b.ref && a.page === b.page && a.sourceDigest.startsWith('sha256:') !== b.sourceDigest.startsWith('sha256:'))
    return 'These pins for the same page use different kinds of evidence. They do not establish two revisions.'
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
  if (!matches(found.info) || found.digest !== source.sourceDigest || !validPdfPageSize(pageSize) ||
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

/** Apply the PDF y-up transform to the top-left, y-down page images in SVG. */
export function revisionSvgMatrix(alignment: PdfRigidAlignment, earlierHeight: number, laterHeight: number): readonly number[] {
  const { cos, sin, translation: t } = alignment
  return [cos, -sin, sin, cos, t.x - sin * laterHeight, earlierHeight - cos * laterHeight - t.y]
}
