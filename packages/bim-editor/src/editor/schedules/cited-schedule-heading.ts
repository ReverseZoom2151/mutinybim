import { canonicalJson, executeCommand, referenceMeasurementStatus, type Command, type ModelState, type ReferenceMeasurement } from '@permitzip/bim-kernel'

export type ScheduleHeadingContext = {
  readonly viewId: string
  readonly readConfirmed: () => ModelState | null
}

export interface ScheduleHeadingPreview {
  readonly modelId: string
  readonly revision: number
  readonly scheduleName: string
  readonly columnId: string
  readonly before?: string
  readonly after: string
  readonly command: Extract<Command, { type: 'edit_schedule' }>
}

export function nativeHeadingSchedule(model: ModelState, viewId: string) {
  const view = model.elements[viewId]
  if (!view || view.kind !== 'view' || view.deleted || view.viewType !== 'schedule') return
  const definition = view.props?.scheduleV2
  // A heading proposal must not convert a legacy view or change a form template.
  if (definition?.presentation.kind === 'list') return { name: view.name, columns: definition.columns }
  return undefined
}

export function exactSavedCitation(model: ModelState, underlayId: string, citation: ReferenceMeasurement): boolean {
  const underlay = model.elements[underlayId]
  if (underlay?.kind !== 'drawing_underlay' || ('deleted' in underlay && underlay.deleted)) return false
  const saved = underlay.referenceMeasurements?.find((r) => r.id === citation.id)
  return Boolean(saved && referenceMeasurementStatus(underlay, saved, citation.source.sourceDigest) === 'accepted' &&
    canonicalJson(saved) === canonicalJson(citation))
}

/** Reuse the native command for previewing and approval. No columns or text are inferred from the source. */
export function previewCitedScheduleHeading(model: ModelState, viewId: string, underlayId: string, citation: ReferenceMeasurement, columnId: string, next: string): ScheduleHeadingPreview | string {
  if (!exactSavedCitation(model, underlayId, citation)) return 'The exact accepted citation is not on the saved model. Open it again after checking the source and review.'
  const schedule = nativeHeadingSchedule(model, viewId)
  const column = schedule?.columns.find((c) => c.id === columnId)
  if (!schedule || !column) return 'Choose an existing column in the saved schedule.'
  const after = next.trim()
  if (!after || after.length > 60) return 'Enter a heading from 1 to 60 characters.'
  if (after === column.heading) return 'The proposed heading is the same as the saved heading.'
  const command: ScheduleHeadingPreview['command'] = {
    type: 'edit_schedule', viewId, steps: [{ op: 'rename_column', columnId, heading: after, expectedRevision: model.revision }],
  }
  const preview = executeCommand(model, command)
  if (!preview.ok) return preview.error.message
  if (preview.changedIds.length !== 1 || preview.changedIds[0] !== viewId || preview.removedIds.length !== 0 ||
      nativeHeadingSchedule(preview.model, viewId)?.columns.find((c) => c.id === columnId)?.heading !== after)
    return 'The command did not preview a change to only this schedule. No proposal was made.'
  return { modelId: model.modelId, revision: model.revision, scheduleName: schedule.name, columnId, before: column.heading, after, command }
}

export const MAX_CITED_HEADING_MAPPINGS = 8

export interface CitedHeadingMapping {
  readonly underlayId: string
  readonly citation: ReferenceMeasurement
  readonly columnId: string
  readonly heading: string
}

export interface CitedHeadingBatchPreview {
  readonly modelId: string
  readonly revision: number
  readonly scheduleName: string
  readonly rows: readonly (CitedHeadingMapping & { readonly before?: string })[]
  readonly command: Extract<Command, { type: 'edit_schedule' }>
}

/** Applies only explicit headings to one native schedule. The whole batch shares a saved revision. */
export function previewCitedHeadingBatch(model: ModelState, viewId: string, mappings: readonly CitedHeadingMapping[]): CitedHeadingBatchPreview | string {
  const schedule = nativeHeadingSchedule(model, viewId)
  if (!schedule) return 'Choose a saved native table schedule.'
  if (mappings.length < 1 || mappings.length > MAX_CITED_HEADING_MAPPINGS) return 'Choose between 1 and 8 explicit heading mappings.'
  const rows: (CitedHeadingMapping & { readonly before?: string })[] = []
  const picked = new Set<string>()
  for (const mapping of mappings) {
    if (!exactSavedCitation(model, mapping.underlayId, mapping.citation)) return 'A selected citation is not accepted on this saved revision.'
    const column = schedule.columns.find((c) => c.id === mapping.columnId)
    if (!column || picked.has(mapping.columnId)) return 'Choose an existing, distinct column for each heading mapping.'
    const heading = mapping.heading.trim()
    if (!heading || heading.length > 60 || heading === column.heading) return 'Each mapping needs a changed heading from 1 to 60 characters.'
    picked.add(mapping.columnId)
    rows.push({ ...mapping, heading, before: column.heading })
  }
  const command: CitedHeadingBatchPreview['command'] = {
    type: 'edit_schedule', viewId,
    steps: rows.map(({ columnId, heading }) => ({ op: 'rename_column', columnId, heading, expectedRevision: model.revision })),
  }
  const preview = executeCommand(model, command)
  if (!preview.ok) return preview.error.message
  const proposed = nativeHeadingSchedule(preview.model, viewId)?.columns
  const expected = schedule.columns.map((column) => {
    const row = rows.find(({ columnId }) => columnId === column.id)
    return row ? { ...column, heading: row.heading } : column
  })
  if (preview.changedIds.length !== 1 || preview.changedIds[0] !== viewId || preview.removedIds.length !== 0 ||
      !proposed || canonicalJson(proposed) !== canonicalJson(expected)) return 'The batch did not preview only the selected schedule headings.'
  return { modelId: model.modelId, revision: model.revision, scheduleName: schedule.name, rows, command }
}
