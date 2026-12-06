import { canonicalJson, elementsOfKind, quantityHandoff, referenceMeasurementStatus, REFERENCE_SOURCE_DIGEST, type ModelState, type Vec2 } from '@permitzip/bim-kernel'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { readReferencePdf } from '../spaces/reference-pdf'
import { underlayPageInfoFrom } from '../spaces/use-underlays'

type PdfRow = ReturnType<typeof quantityHandoff>['pdfMeasurements'][number]
type Exclusion = 'pending' | 'stale' | 'unverified' | 'omitted'
type Observation = { readonly digest: string; readonly pageSize: Vec2 }
const checkBatchSize = 4
type SelectedPlacements = ReadonlySet<string>

export function savedQuantityPlacements(model: ModelState) {
  return elementsOfKind(model.elements, 'drawing_underlay').filter((u) =>
    u.source.format === 'pdf' && u.referenceMeasurements?.length)
}

/** Recheck only pins with potentially eligible saved evidence, not all placed drawing pages. */
export async function observeSavedQuantitySources(port: EditorDataHost['underlays'], projectId: string, model: ModelState, signal: AbortSignal, selected?: SelectedPlacements) {
  const found = new Map<string, Observation>()
  const underlays = savedQuantityPlacements(model).filter((u) =>
    (!selected || selected.has(u.id)) && u.source.sourceDigest && REFERENCE_SOURCE_DIGEST.test(u.source.sourceDigest) &&
    u.referenceMeasurements?.some((row) => row.review === 'accepted' && referenceMeasurementStatus(u, row) === 'unverified'))
  for (let i = 0; i < underlays.length; i += checkBatchSize) {
    signal.throwIfAborted()
    await Promise.all(underlays.slice(i, i + checkBatchSize).map(async (u) => {
      try {
        const { source } = u
        const { info, digest } = await readReferencePdf(port, projectId, source, signal)
        const page = source.page
        if (!page || info.fileId !== source.ref || info.page !== page || !REFERENCE_SOURCE_DIGEST.test(digest)) return
        // A host original hash is separate from preview bytes. Confirm the
        // same metadata on both sides of that preview read, outside the cache.
        if (digest.startsWith('sha256:')) {
          const current = await underlayPageInfoFrom(port, projectId, source.ref, page, true)
          if (current.format !== 'pdf' || current.fileId !== source.ref || current.page !== page ||
              current.sourceDigest !== digest || current.width !== info.width || current.height !== info.height) return
        }
        if (!signal.aborted) found.set(u.id, { digest, pageSize: { x: info.width, y: info.height } })
      } catch {
        // A denied, changed-during-read, or unavailable source is unverified.
        // Keep the remaining eligible pages usable, without substituting a pin.
      }
    }))
  }
  signal.throwIfAborted()
  return found
}

function pinKind(digest: string) {
  if (!REFERENCE_SOURCE_DIGEST.test(digest)) return 'unknown'
  return digest.startsWith('preview-') ? 'verified-page-image-sha256' : 'host-original-pdf-sha256'
}

function evidenceFor(row: PdfRow, observation?: Observation) {
  const observedDigest = row.status === 'unverified' || row.status === 'accepted' ? observation?.digest : undefined
  const kind = pinKind(row.source.digest)
  const identity = {
    underlayId: row.underlayId, measurementId: row.id, label: row.label,
    source: { ...row.source, pinKind: kind, ...(observedDigest ? { observedDigest } : {}) },
  }
  const exclude = (status: Exclusion, reason: string) => ({ ...identity, status, reason })
  if (row.status === 'pending') return exclude('pending', 'awaiting-review')
  if (row.status === 'omitted') return exclude('omitted', 'omitted-by-review')
  if (row.status === 'stale') return exclude('stale', 'saved-pin-or-scale-changed')
  if (!observation || kind === 'unknown') return exclude('unverified', 'source-not-verified')
  if (kind !== pinKind(observation.digest)) return exclude('unverified', 'source-hash-kind-differs')
  if (row.source.digest !== observation.digest) return exclude('stale', 'source-hash-changed')
  if (row.pageSize.x !== observation.pageSize.x || row.pageSize.y !== observation.pageSize.y)
    return exclude('stale', 'page-size-changed')
  if (!Number.isFinite(row.value) || row.value <= 0) return exclude('unverified', 'invalid-quantity')
  return { ...identity, status: 'accepted' as const, kind: row.kind, unit: row.unit, value: row.value, pageSize: row.pageSize }
}

/** The caller supplies only an acknowledged, complete model snapshot. Native quantities never add the PDF rows. */
export function savedQuantityReceipt(model: ModelState, observations: ReadonlyMap<string, Observation>, selected?: SelectedPlacements) {
  const placements = selected ? savedQuantityPlacements(model).filter((u) => selected.has(u.id)).map((u) => ({
    underlayId: u.id, provider: u.source.provider, ref: u.source.ref, page: u.source.page, name: u.source.name, digest: u.source.sourceDigest,
  })) : undefined
  if (selected && (!selected.size || selected.size !== placements?.length))
    throw new Error('The saved PDF placement selection is empty or changed. Select the current pages again.')
  const handoff = quantityHandoff(model)
  const rows = handoff.pdfMeasurements.filter((r) => !selected || selected.has(r.underlayId)).map((r) => evidenceFor(r, observations.get(r.underlayId)))
  const native = handoff.modelQuantities.map(({ contributors: _contributors, ...quantity }) => quantity)
  if (native.some((row) => !Number.isFinite(row.value))) throw new Error('A saved model quantity is not a finite number. It could not be receipted.')
  const excludedCounts: Record<Exclusion, number> = { pending: 0, stale: 0, unverified: 0, omitted: 0 }
  const excludedPdfEvidence = rows.filter((row) => row.status !== 'accepted')
  for (const row of excludedPdfEvidence) excludedCounts[row.status]++
  return {
    schema: 'mutiny.saved-quantity-receipt/1' as const,
    capture: { modelId: model.modelId, revision: model.revision, kind: 'acknowledged-saved-model' as const },
    publication: 'local-receipt-not-issued' as const,
    scope: selected ? 'saved-model-takeoff-and-selected-pdf-placements' as const : 'saved-model-takeoff-and-separate-pdf-evidence' as const,
    ...(placements ? { selectedPdfPlacements: placements } : {}),
    excludedCounts, nativeQuantities: native,
    acceptedPdfQuantities: rows.filter((row) => row.status === 'accepted'), excludedPdfEvidence,
  }
}

export type SavedQuantityReceipt = ReturnType<typeof savedQuantityReceipt>
export function savedQuantityReceiptJson(receipt: SavedQuantityReceipt): string { return canonicalJson(receipt) + '\n' }

const csvColumns = [
  'record', 'schema', 'capture_kind', 'model_id', 'saved_revision', 'publication', 'scope', 'record_status', 'exclusion_reason',
  'label', 'quantity_key', 'measure', 'group', 'size', 'stage_id', 'type_id', 'quantity_kind', 'unit', 'quantity',
  'underlay_id', 'measurement_id', 'source_provider', 'source_ref', 'source_page', 'source_name',
  'saved_digest', 'saved_digest_kind', 'observed_digest', 'page_width_pt', 'page_height_pt',
] as const
type CsvField = typeof csvColumns[number]
type CsvRecord = Partial<Record<CsvField, string | number | null>>

function csvCell(value?: string | number | null): string {
  if (typeof value !== 'string') return value == null ? '' : String(value)
  // Quote delimiters, and render user-controlled formula-looking text inert
  // when the receipt is opened in a spreadsheet. JSON keeps the exact text.
  const field = /^[\s\u0000-\u001f]*[=+@-]/u.test(value) || /^[\t\r\n]/u.test(value) ? `'${value}` : value
  return /[",\r\n]/u.test(field) ? `"${field.replaceAll('"', '""')}"` : field
}

export function savedQuantityReceiptCsv(receipt: SavedQuantityReceipt): string {
  const meta = {
    schema: receipt.schema, capture_kind: receipt.capture.kind, model_id: receipt.capture.modelId,
    saved_revision: receipt.capture.revision, publication: receipt.publication, scope: receipt.scope,
  }
  const pdf = (r: SavedQuantityReceipt['acceptedPdfQuantities'][number] | SavedQuantityReceipt['excludedPdfEvidence'][number]): CsvRecord => ({
    label: r.label, underlay_id: r.underlayId, measurement_id: r.measurementId, source_provider: r.source.provider,
    source_ref: r.source.ref, source_page: r.source.page, source_name: r.source.name, saved_digest: r.source.digest,
    saved_digest_kind: r.source.pinKind, observed_digest: r.source.observedDigest, record_status: r.status,
  })
  const rows: CsvRecord[] = [
    { record: 'receipt' },
    ...(receipt.selectedPdfPlacements ?? []).map((r) => ({ record: 'selected_pdf_placement', underlay_id: r.underlayId,
      source_provider: r.provider, source_ref: r.ref, source_page: r.page, source_name: r.name,
      saved_digest: r.digest, saved_digest_kind: r.digest ? pinKind(r.digest) : 'unknown' })),
    ...receipt.nativeQuantities.map((r) => ({ record: 'native_quantity', record_status: 'saved', label: r.label,
      quantity_key: r.key, measure: r.measure, group: r.group, size: r.size, stage_id: r.stageId, type_id: r.typeId,
      quantity_kind: r.kind, unit: r.unit, quantity: r.value })),
    ...receipt.acceptedPdfQuantities.map((r) => ({ ...pdf(r), record: 'pdf_quantity', quantity_kind: r.kind,
      unit: r.unit, quantity: r.value, page_width_pt: r.pageSize.x, page_height_pt: r.pageSize.y })),
    ...receipt.excludedPdfEvidence.map((r) => ({ ...pdf(r), record: 'excluded_pdf_evidence', exclusion_reason: r.reason })),
  ]
  return [csvColumns.join(','), ...rows.map((row) => {
    const projected: CsvRecord = { ...meta, ...row }
    return csvColumns.map((column) => csvCell(projected[column])).join(',')
  })].join('\r\n') + '\r\n'
}

/** JSON package containing both exact files. Individual hashes detect incomplete or modified pairs. */
export async function savedQuantityReceiptPair(receipt: SavedQuantityReceipt): Promise<string> {
  const name = `saved-quantity-receipt-r${receipt.capture.revision}`
  const files = await Promise.all([
    { name: name + '.json', text: savedQuantityReceiptJson(receipt) },
    { name: name + '.csv', text: savedQuantityReceiptCsv(receipt) },
  ].map(async (file) => {
    const bytes = new TextEncoder().encode(file.text)
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    return { ...file, encoding: 'utf-8' as const, sizeBytes: bytes.length,
      digest: `sha256:${Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')}` }
  }))
  return canonicalJson({
    schema: 'mutiny.saved-quantity-receipt-pair/1', capture: receipt.capture, scope: receipt.scope,
    publication: receipt.publication, ...(receipt.selectedPdfPlacements ? { selectedPdfPlacements: receipt.selectedPdfPlacements } : {}),
    files,
  }) + '\n'
}
