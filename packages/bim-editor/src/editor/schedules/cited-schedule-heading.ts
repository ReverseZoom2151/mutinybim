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
