import { REFERENCE_MEASUREMENT_MAX_POINTS, REFERENCE_SOURCE_DIGEST, type DrawingUnderlay, type ReferenceMeasurement, type Vec2 } from '@permitzip/bim-kernel'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { readReferencePdf } from './reference-pdf'
import { underlayPageInfoFrom } from './use-underlays'

type Citation = Pick<ReferenceMeasurement, 'source' | 'pageSize' | 'points' | 'review'>
type Source = DrawingUnderlay['source']
export type PinnedReferencePdf = ReferenceMeasurement['source']

/** A locator is tailored to a saved record, not a path, share grant, or trust claim. */
export function referenceCitationLocator(projectId: string, underlayId: string, row: ReferenceMeasurement): string {
  const { source, pageSize, kind, points, quantity } = row
  return JSON.stringify(['mutiny.pdf-citation/1', projectId, underlayId, row.id, source.provider, source.ref,
    source.page, source.sourceDigest, kind, [pageSize.x, pageSize.y], points.map(({ x, y }) => [x, y]), quantity.value])
}

/** Resolve only inside currently available, accepted model records before reading any source bytes. */
export function findReferenceCitation(projectId: string, underlay: DrawingUnderlay, text: string): ReferenceMeasurement | undefined {
  let locator: unknown
  try { locator = JSON.parse(text) } catch { return undefined }
  if (!Array.isArray(locator) || locator.length !== 12 || locator[0] !== 'mutiny.pdf-citation/1' ||
      locator[1] !== projectId || locator[2] !== underlay.id || typeof locator[3] !== 'string') return undefined
  const canonical = JSON.stringify(locator)
  return underlay.referenceMeasurements?.find((row) => row.id === locator[3] && row.review === 'accepted' &&
    isPinnedReferencePdf(row.source) && referenceCitationLocator(projectId, underlay.id, row) === canonical)
}

export function isPinnedReferencePdf(source: Source): source is PinnedReferencePdf {
  return source.format === 'pdf' && Boolean(source.ref) && Number.isInteger(source.page) && source.page! > 0 &&
    typeof source.sourceDigest === 'string' && REFERENCE_SOURCE_DIGEST.test(source.sourceDigest)
}

export function samePinnedReferencePage(a: Source, b: Source): boolean {
  return a.format === b.format && a.provider === b.provider && a.ref === b.ref && a.page === b.page && a.sourceDigest === b.sourceDigest
}

function validPageSize({ x, y }: Vec2): boolean {
  return [x, y].every((v) => Number.isFinite(v) && v > 0 && v <= 1e9)
}

/** Use the saved source, never the currently placed underlay. No substitute revision is a citation. */
export async function readReferenceCitation(port: EditorDataHost['underlays'], projectId: string, citation: Citation, signal: AbortSignal) {
  signal.throwIfAborted()
  const { source, pageSize, points } = citation
  if (citation.review !== 'accepted' || !isPinnedReferencePdf(source) ||
      !validPageSize(pageSize) || !points.length || points.length > REFERENCE_MEASUREMENT_MAX_POINTS ||
      points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > pageSize.x || p.y > pageSize.y)) {
    throw new Error('This measurement does not have a usable saved PDF citation.')
  }
  return (await readExactPage(port, projectId, source, signal, pageSize)).blob
}

/** The split never pins a source or uses the mutable preview being used to draw. */
export async function readPlacedReferencePdf(port: EditorDataHost['underlays'], projectId: string, source: Source, signal: AbortSignal) {
  signal.throwIfAborted()
  if (!isPinnedReferencePdf(source)) throw new Error('The placed PDF has no saved page pin.')
  return readExactPage(port, projectId, source, signal)
}

async function readExactPage(port: EditorDataHost['underlays'], projectId: string, source: PinnedReferencePdf, signal: AbortSignal, expectedSize?: Vec2) {
  const result = await readReferencePdf(port, projectId, source, signal)
  signal.throwIfAborted()
  const pageSize = expectedSize ?? { x: result.info.width, y: result.info.height }
  function isPage(info: typeof result.info) {
    return info.format === 'pdf' && info.fileId === source.ref && info.page === source.page &&
      info.width === pageSize.x && info.height === pageSize.y
  }
  if (!validPageSize(pageSize) || !isPage(result.info) || result.digest !== source.sourceDigest)
    throw new Error('The available drawing is not the page revision saved for this view.')
  // When the pin is the PDF hash (rather than the picture's hash), confirm that
  // the host's source identity didn't change while the separate picture loaded.
  if (source.sourceDigest.startsWith('sha256:')) {
    const confirmed = await underlayPageInfoFrom(port, projectId, source.ref, source.page, true)
    signal.throwIfAborted()
    if (!isPage(confirmed) || confirmed.sourceDigest !== source.sourceDigest)
      throw new Error('The available drawing changed while its pinned page was being opened.')
  }
  return { blob: result.blob, pageSize }
}
