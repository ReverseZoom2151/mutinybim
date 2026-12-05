import { executeCommand, modelBlocks, renderModelBlock, type Command, type ModelState, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import { exactSavedCitation } from './cited-schedule-heading'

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
