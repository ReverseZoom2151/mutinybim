import { canonicalBytes, canonicalJson, elementsOfKind, fieldProviderRegistry, payloadDigest, REFERENCE_PDF_BYTES_DIGEST, type ModelState, type ViewElement } from '@permitzip/bim-kernel'
import { buildRowSet } from '@permitzip/bim-kernel/schedules'
import { impactEvidenceKey, type ReviewedImpactPair } from './pdf-revision-impact-set'
import { reviewPdfRevisionImpact } from './pdf-revision-impact'
import { pdfRevisionKey, pdfRevisionSourceReceipt } from './pdf-revision-pair'

export const MAX_SCHEDULE_LINKS = 16
const MAX_CELLS = 2500
const quantityPaths = new Set(['qto.count', 'qto.length', 'qto.area', 'qto.area_net'])

export type ScheduleQuantityCell = {
  readonly viewId: string
  readonly rowKey: string
  readonly elementId: string
  readonly columnId: string
}
export type ScheduleImpactLocator = ScheduleQuantityCell & {
  readonly earlierKey: string
  readonly laterKey: string
  readonly underlayId: string
  readonly measurementId: string
}

type SavedSchedule = ViewElement & { readonly props: NonNullable<ViewElement['props']> }
function supported(el: ViewElement | undefined): el is SavedSchedule {
  const definition = el?.props?.scheduleV2
  return Boolean(el && !el.deleted && el.viewType === 'schedule' && definition?.itemize === true && definition.source.kind === 'classes' &&
    definition.columns.some((column) => column.kind === 'field' && typeof column.path === 'string' && quantityPaths.has(column.path)))
}

export function savedImpactSchedules(model: ModelState): readonly SavedSchedule[] {
  return elementsOfKind(model.elements, 'view').filter(supported)
}

/** The saved native engine decides item membership and quantity cells, never the PDF mark or a display label. */
export function impactScheduleCells(model: ModelState, viewId: string) {
  const view = Object.hasOwn(model.elements, viewId) ? model.elements[viewId] : undefined
  if (view?.kind !== 'view' || !supported(view)) throw new Error('Choose a saved itemized schedule with native takeoff quantities.')
  const definition = view.props.scheduleV2!
  const rows = buildRowSet(model, definition, { viewId, revision: model.revision, registry: fieldProviderRegistry() })
  const nativeColumns = new Set(definition.columns.flatMap((column) =>
    column.kind === 'field' && typeof column.path === 'string' && quantityPaths.has(column.path) ? [column.id] : []))
  const columns = rows.columns.filter((column) => nativeColumns.has(column.id) && column.kind === 'field' && column.valueType === 'quantity')
  if (rows.rowCount * columns.length > MAX_CELLS) throw new Error('Choose a smaller itemized schedule for this local review.')
  return rows.rowKeys.flatMap((rowKey, i) => {
    const element = model.elements[rows.elementIds[i] ?? '']
    const members = rows.rowElementIds?.[i]
    if (!element || ('deleted' in element && element.deleted) || (members && (members.length !== 1 || members[0] !== element.id))) return []
    return columns.flatMap((column) => {
      const col = rows.values.get(column.id)
      if (col?.type !== 'quantity') return []
      const value = col.values[i]
      if (value === undefined || !Number.isFinite(value)) return []
      return [{
        viewId, rowKey, elementId: element.id, elementVersion: element.version, viewVersion: view.version,
        columnId: column.id, heading: column.heading, quantity: { kind: col.kind, value },
      }]
    })
  })
}

type ImpactQuantity = ReturnType<typeof impactScheduleCells>[number]
export type ReviewedScheduleImpact = {
  readonly model: { readonly id: string; readonly revision: number; readonly digest: string }
  readonly locator: ScheduleImpactLocator
  readonly alignmentAndMarks: string
  readonly measurement: {
    readonly label: string
    readonly quantity: ImpactQuantity['quantity']
    readonly regions: readonly number[]
  }
  readonly scheduleCell: ImpactQuantity
}

/**
 * A human picks the correspondence. Even equal amounts or overlapping model
 * geometry are not a correspondence. Paper and native amounts stay separate.
 */
export function previewScheduleImpact(model: ModelState, pair: ReviewedImpactPair, locator: ScheduleImpactLocator): ReviewedScheduleImpact {
  if (pair.earlier.key !== locator.earlierKey || pair.later.key !== locator.laterKey ||
      pdfRevisionKey(pair.earlier.source) !== pair.earlier.key || pdfRevisionKey(pair.later.source) !== pair.later.key) {
    throw new Error('The kept page pair differs from the reviewed schedule correspondence.')
  }
  if (![pair.earlier, pair.later].every((side) => REFERENCE_PDF_BYTES_DIGEST.test(side.source.sourceDigest))) {
    throw new Error('Review both original pinned PDF digests before keeping a schedule correspondence.')
  }
  const underlays = elementsOfKind(model.elements, 'drawing_underlay')
  const impact = reviewPdfRevisionImpact({
    underlays, earlierKey: pair.earlier.key, earlierSize: pair.earlier.pageSize, laterSize: pair.later.pageSize,
    alignment: pair.alignment, regions: pair.regions,
  })
  if (impact.status !== 'review' || impact.limited || impactEvidenceKey(underlays, pair.earlier.key) !== pair.evidenceKey ||
      canonicalJson(impact) !== canonicalJson(pair.review)) throw new Error('Check the marked impact against this saved model again.')
  const row = impact.rows.find((r) => r.underlayId === locator.underlayId && r.measurementId === locator.measurementId)
  if (row?.status !== 'fresh-review') throw new Error('Only measurements touched by a reviewed mark can flag a schedule cell.')
  const placement = model.elements[row.underlayId]
  const matches = placement?.kind === 'drawing_underlay' ? placement.referenceMeasurements?.filter((m) =>
    m.id === row.measurementId && m.review === 'accepted' && pdfRevisionKey(m.source) === pair.earlier.key) : []
  const measured = matches?.length === 1 ? matches[0] : undefined
  if (!measured || !Number.isFinite(measured.quantity.value)) throw new Error('The exact earlier accepted measurement is unavailable.')
  const cell = impactScheduleCells(model, locator.viewId).find((c) => c.rowKey === locator.rowKey && c.columnId === locator.columnId)
  if (!cell || cell.elementId !== locator.elementId) throw new Error('The itemized row no longer belongs to the selected native element.')
  if (cell.quantity.kind !== measured.quantity.kind) throw new Error('Choose a native quantity of the same kind as the PDF measurement.')
  return {
    model: { id: model.modelId, revision: model.revision, digest: payloadDigest(canonicalBytes(model)) },
    locator,
    alignmentAndMarks: canonicalJson([pair.alignment, pair.regions, pair.earlier.anchors, pair.later.anchors, pair.earlier.pageSize, pair.later.pageSize]),
    measurement: { label: measured.label, quantity: measured.quantity, regions: row.regions },
    scheduleCell: cell,
  }
}

/** Run only after re-opening the pair's exact PDFs. A same-revision branch is not a match unless its saved bytes match. */
export function verifyScheduleImpact(model: ModelState, pairs: readonly ReviewedImpactPair[], expected: readonly ReviewedScheduleImpact[]) {
  if (expected.length > MAX_SCHEDULE_LINKS) throw new Error('Keep fewer reviewed schedule correspondences.')
  const digest = payloadDigest(canonicalBytes(model))
  const used = new Set<string>()
  return expected.map((pin) => {
    if (pin.model.id !== model.modelId || pin.model.revision !== model.revision || pin.model.digest !== digest) {
      throw new Error('The saved schedule scope changed. Review the correspondence on the current saved model.')
    }
    const { locator } = pin
    const key = canonicalJson([locator.earlierKey, locator.laterKey, locator.underlayId, locator.measurementId])
    if (used.has(key)) throw new Error('Keep only one schedule correspondence for each marked measurement.')
    used.add(key)
    const pair = pairs.find((p) => p.earlier.key === locator.earlierKey && p.later.key === locator.laterKey)
    if (!pair) throw new Error('A reviewed schedule correspondence has no exact kept page pair.')
    const checked = previewScheduleImpact(model, pair, locator)
    if (canonicalJson(checked) !== canonicalJson(pin)) throw new Error('A reviewed measurement or native schedule cell changed.')
    return {
      model: checked.model,
      earlier: pdfRevisionSourceReceipt(pair.earlier.source), later: pdfRevisionSourceReceipt(pair.later.source),
      underlayId: locator.underlayId, measurementId: locator.measurementId, measurement: checked.measurement,
      scheduleCell: checked.scheduleCell, action: 'needs-fresh-review' as const,
    }
  })
}
