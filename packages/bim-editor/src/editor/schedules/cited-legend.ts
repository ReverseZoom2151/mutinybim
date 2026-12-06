import { canonicalJson, executeCommand, modelBlocks, renderModelBlock, type Command, type ModelState, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import { exactSavedCitation, nativeHeadingSchedule, type CitedHeadingBatchPreview } from './cited-schedule-heading'

export type CitedLegendCommand = Extract<Command, { type: 'edit_reviewed_legend' }>

export function savedLegends(model: ModelState) {
  return modelBlocks(model).filter((ref) => ref.kind === 'legend' && !ref.spec.calc)
}

export interface LegendPreview {
  readonly command: CitedLegendCommand
  readonly sheet: string
  readonly before: { readonly title: string; readonly showQuantities: boolean; readonly text: string }
  readonly after: { readonly title: string; readonly showQuantities: boolean; readonly text: string }
}

export type CitedLegendMapping = { readonly underlayId: string; readonly citation: ReferenceMeasurement; readonly itemId: string;
  readonly title: string; readonly showQuantities: boolean }

/** Reuse the two native, revision-checked commands as one atomic edit. */
export function previewCitedMixedBatch(model: ModelState, headings: CitedHeadingBatchPreview, mapping: CitedLegendMapping) {
  const legend = previewCitedLegend(model, mapping.underlayId, mapping.citation, mapping.itemId, mapping.title, mapping.showQuantities)
  if (typeof legend === 'string') return legend
  const command: Extract<Command, { type: 'batch_edits' }> = {
    type: 'batch_edits', label: 'Change reviewed schedule headings and live legend', commands: [headings.command, legend.command],
  }
  const result = executeCommand(model, command)
  if (!result.ok) return result.error.message
  const expected = new Set([headings.command.viewId, legend.command.itemId])
  const after = renderModelBlock(result.model, mapping.itemId)
  const beforeColumns = nativeHeadingSchedule(model, headings.command.viewId)?.columns
  const columns = nativeHeadingSchedule(result.model, headings.command.viewId)?.columns
  const wanted = beforeColumns?.map((column) => {
    const row = headings.rows.find((entry) => entry.columnId === column.id)
    return row ? { ...column, heading: row.heading } : column
  })
  if (result.changedIds.length !== expected.size || result.changedIds.some((id) => !expected.has(id)) || result.removedIds.length !== 0 ||
      !columns || !wanted || canonicalJson(columns) !== canonicalJson(wanted) ||
      after?.spec.table?.kind !== 'legend' || after.title?.toUpperCase() !== legend.after.title ||
      (after.spec.table.showQuantities === true) !== legend.after.showQuantities || after.rendered.text !== legend.after.text)
    return 'The mixed batch did not preview only the selected schedule and legend.'
  return { command, legend }
}

export function previewCitedLegend(model: ModelState, underlayId: string, citation: ReferenceMeasurement, itemId: string, title: string, showQuantities: boolean): LegendPreview | string {
  if (!exactSavedCitation(model, underlayId, citation)) return 'Save and verify the accepted PDF citation before proposing a legend change.'
  const before = renderModelBlock(model, itemId)
  if (!before || before.spec.table?.kind !== 'legend' || before.spec.calc) return 'Pick a live legend on a saved sheet.'
  const name = title.trim()
  if (!name || name.length > 120) return 'Enter a legend title from 1 to 120 characters.'
  const command: CitedLegendCommand = {
    type: 'edit_reviewed_legend', itemId, sheetId: before.sheetId, expectedModelId: model.modelId, expectedRevision: model.revision,
    underlayId, citationId: citation.id, sourceDigest: citation.source.sourceDigest, title: name, showQuantities,
  }
  const result = executeCommand(model, command)
  if (!result.ok) return result.error.message
  const after = renderModelBlock(result.model, itemId)
  if (result.changedIds.length !== 1 || result.changedIds[0] !== itemId || result.removedIds.length !== 0 ||
      after?.spec.table?.kind !== 'legend' || after.sheetId !== before.sheetId) return 'This would change more than the chosen legend. Nothing was sent.'
  return {
    command, sheet: `${before.sheetNumber} · ${before.sheetName}`,
    before: { title: (before.title?.trim() || 'LEGEND').toUpperCase(), showQuantities: before.spec.table.showQuantities === true, text: before.rendered.text },
    after: { title: (after.title?.trim() || 'LEGEND').toUpperCase(), showQuantities: after.spec.table.showQuantities === true, text: after.rendered.text },
  }
}
