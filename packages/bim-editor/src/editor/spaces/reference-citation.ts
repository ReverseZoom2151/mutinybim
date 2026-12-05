import { REFERENCE_MEASUREMENT_MAX_POINTS, REFERENCE_SOURCE_DIGEST, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { readReferencePdf } from './reference-pdf'
import { underlayPageInfoFrom } from './use-underlays'

type Citation = Pick<ReferenceMeasurement, 'source' | 'pageSize' | 'points' | 'review'>

/** Use the saved source, never the currently placed underlay. No substitute revision is a citation. */
export async function readReferenceCitation(port: EditorDataHost['underlays'], projectId: string, citation: Citation, signal: AbortSignal) {
  signal.throwIfAborted()
  const { source, pageSize, points } = citation
  if (citation.review !== 'accepted' || !REFERENCE_SOURCE_DIGEST.test(source.sourceDigest) ||
      ![pageSize.x, pageSize.y].every((v) => Number.isFinite(v) && v > 0 && v <= 1e9) || !points.length || points.length > REFERENCE_MEASUREMENT_MAX_POINTS ||
      points.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x > pageSize.x || p.y > pageSize.y)) {
    throw new Error('This measurement does not have a usable saved PDF citation.')
  }
  const result = await readReferencePdf(port, projectId, source, signal)
  signal.throwIfAborted()
  function isPage(info: typeof result.info) {
    return info.format === 'pdf' && info.fileId === source.ref && info.page === source.page &&
      info.width === pageSize.x && info.height === pageSize.y
  }
  if (!isPage(result.info) || result.digest !== source.sourceDigest)
    throw new Error('The available drawing is not the page revision this measurement cites.')
  // When the pin is the PDF hash (rather than the picture's hash), confirm that
  // the host's source identity didn't change while the separate picture loaded.
  if (source.sourceDigest.startsWith('sha256:')) {
    const confirmed = await underlayPageInfoFrom(port, projectId, source.ref, source.page, true)
    signal.throwIfAborted()
    if (!isPage(confirmed) || confirmed.sourceDigest !== source.sourceDigest)
      throw new Error('The available drawing changed while its cited page was being opened.')
  }
  return result.blob
}
