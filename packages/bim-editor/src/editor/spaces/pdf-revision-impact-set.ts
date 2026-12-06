import { canonicalJson, type DrawingUnderlay, type Vec2 } from '@permitzip/bim-kernel'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { reviewPdfRevisionImpact, type PdfChangeRegion, type PdfImpactReview } from './pdf-revision-impact'
import { pdfRevisionKey, pdfRevisionSourceReceipt, readPinnedPdfRevision, type PdfRigidAlignment, type PinnedPdfRevision } from './pdf-revision-pair'

export const MAX_IMPACT_PAIRS = 8
type Side = PinnedPdfRevision & { readonly pageSize: Vec2; readonly anchors: readonly Vec2[] }
export type ReviewedImpactPair = {
  readonly earlier: Side
  readonly later: Side
  readonly alignment: PdfRigidAlignment
  readonly regions: readonly PdfChangeRegion[]
  readonly review: PdfImpactReview
  readonly evidenceKey: string
}

/** Match only accepted measurements on this page. No reviewer notes enter the set. */
export function impactEvidenceKey(underlays: readonly DrawingUnderlay[], earlierKey: string): string {
  const rows = underlays.flatMap((u) => (u.referenceMeasurements ?? []).flatMap((m) =>
    m.review === 'accepted' && pdfRevisionKey(m.source) === earlierKey
      ? [{ underlayId: u.id, id: m.id, label: m.label, pageSize: m.pageSize, points: m.points,
        calibration: m.calibration, quantity: m.quantity, compoundArea: m.compoundArea, deduction: m.deduction }]
      : []))
  return canonicalJson(rows)
}

export async function collectPdfImpactSet(port: EditorDataHost['underlays'], projectId: string, underlays: readonly DrawingUnderlay[],
  entries: readonly ReviewedImpactPair[], signal: AbortSignal) {
  if (!entries.length || entries.length > MAX_IMPACT_PAIRS) throw new Error('Review at least one pinned page pair first.')
  const received = new Map<string, Awaited<ReturnType<typeof readPinnedPdfRevision>>['pageSize']>()
  async function check(side: Side) {
    const stored = received.get(side.key)
    if (stored) {
      if (stored.x !== side.pageSize.x || stored.y !== side.pageSize.y) throw new Error('Different page sizes were reviewed for one pinned page.')
      return
    }
    try {
      received.set(side.key, (await readPinnedPdfRevision(port, projectId, side, signal)).pageSize)
    } catch { throw new Error(`${side.source.name}, page ${side.source.page}: the exact pinned page could not be verified.`) }
  }
  const unique = new Set<string>()
  for (const { earlier, later, alignment, regions, review, evidenceKey } of entries) {
    signal.throwIfAborted()
    if (unique.has(earlier.key)) throw new Error('Resolve conflicting later pages for an earlier source before downloading.')
    unique.add(earlier.key)
    const current = reviewPdfRevisionImpact({
      underlays, earlierKey: earlier.key, earlierSize: earlier.pageSize, laterSize: later.pageSize, alignment, regions,
    })
    if (current.status !== 'review' || current.limited || canonicalJson(current) !== canonicalJson(review) ||
        impactEvidenceKey(underlays, earlier.key) !== evidenceKey) throw new Error(`${earlier.source.name}, page ${earlier.source.page}: its reviewed evidence changed.`)
    await check(earlier)
    await check(later)
  }
  signal.throwIfAborted()
  function side({ source, pageSize, anchors }: Side) {
    return { source: pdfRevisionSourceReceipt(source), pageSize, anchors }
  }
  return {
    schema: 'mutiny.pdf-revision-impact-set/1',
    status: 'comparison-only',
    coverage: 'marked-regions-only',
    units: 'PDF points from lower left',
    pairs: entries.map(({ earlier, later, alignment, regions, review }) => ({
      earlier: side(earlier), later: side(later), laterToEarlier: alignment, regions, review,
    })),
  }
}
