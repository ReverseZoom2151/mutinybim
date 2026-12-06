/** @jest-environment jsdom */
import '@testing-library/jest-dom'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import {
  DEFAULT_SETTINGS, asElementId, asRevision, canonicalJson, executeCommand, planCommit, type DrawingItem, type DrawingUnderlay, type ModelState, type Sheet,
  type ReferenceMeasurement, type ScheduleDefinitionV2, type ViewElement,
} from '@permitzip/bim-kernel'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { QuantityHandoffButton } from '../src/editor/schedules/QuantityHandoff'
import { previewCitedScheduleHeading } from '../src/editor/schedules/cited-schedule-heading'
import { previewCitedLegend } from '../src/editor/schedules/cited-legend'
import type { SubmitCommand } from '../src/editor/views-sheets/types'

const source = { ref: 'reviewed', page: 2, name: 'Coordination plan.pdf', provider: 'local', format: 'pdf', sourceDigest: `sha256:${'a'.repeat(64)}` } as const
const row: ReferenceMeasurement = {
  id: 'm', label: 'Saved wall evidence', source, pageSize: { x: 120, y: 100 }, kind: 'length', points: [{ x: 20, y: 30 }, { x: 60, y: 30 }],
  calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 50, rotationDeg: 0, method: 'two_points' },
  quantity: { kind: 'length', value: 2 }, review: 'accepted',
}
const drawing: DrawingUnderlay = { id: asElementId('u'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
  source, calibration: row.calibration, referenceMeasurements: [row] }
const definition: ScheduleDefinitionV2 = { name: 'Wall takeoff', source: { kind: 'classes', includeSubclasses: true, classes: ['arch.wall'] },
  columns: [{ kind: 'field', id: 'mark', path: 'mark', heading: 'Old tag' }, { kind: 'field', id: 'name', path: 'name', heading: 'Name' }],
  presentation: { kind: 'list' }, filters: [], sort: [], groups: [], grandTotals: false, itemize: true, display: { textSizeMm: 2.5, emptyText: 'None' } }
const view: ViewElement = { id: asElementId('v'), kind: 'view', viewType: 'schedule', version: 1, authoredRev: {}, name: 'Wall takeoff',
  cropMin: { x: 0, y: 0 }, cropMax: { x: 1, y: 1 }, props: { scheduleV2: definition } }
const partition = { level: 'level', discipline: 'architecture', zone: 'documents' } as const
const sheet: Sheet = { id: asElementId('s'), version: 1, authoredRev: {}, kind: 'sheet', number: 'A101', title: 'Coordination', viewIds: [], partition }
const legend: DrawingItem = { id: asElementId('lg'), version: 1, authoredRev: {}, kind: 'drawing_item', ownerId: sheet.id, shape: 'field_block',
  partition, points: [{ x: 30, y: 120 }], block: { title: 'Original legend', template: 'Original legend', table: { kind: 'legend', showQuantities: false, groupBy: 'category' } } }
const model: ModelState = { modelId: 'demo', revision: asRevision(8), elements: { v: view, u: drawing, s: sheet, lg: legend }, connections: [], settings: DEFAULT_SETTINGS }
const secondSource = { ...source, ref: 'reviewed-two', page: 1, name: 'Schedule detail.pdf', sourceDigest: `sha256:${'c'.repeat(64)}` } as const
const secondRow: ReferenceMeasurement = { ...row, source: secondSource, label: 'Saved naming evidence' }
const secondDrawing: DrawingUnderlay = { ...drawing, id: asElementId('u2'), source: secondSource, referenceMeasurements: [secondRow] }
const batchDefinition: ScheduleDefinitionV2 = { ...definition, columns: [...definition.columns, { kind: 'field', id: 'alternate', path: 'name', heading: 'Unselected' }] }
const batchModel: ModelState = { ...model, elements: { ...model.elements, u2: secondDrawing, v: { ...view, props: { scheduleV2: batchDefinition } } } }
const previousFetch = globalThis.fetch
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:verified' })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })
beforeEach(() => {
  globalThis.fetch = jest.fn(async () => ({ ok: true, blob: async () => new Blob(['fixture'], { type: 'image/png' }) } as Response))
})
afterAll(() => { globalThis.fetch = previousFetch })

function show(theme: 'light' | 'dark', initial = model, missingOriginal = false) {
  let head = initial, fileChanged = missingOriginal, secondChanged = false, changeOnNextRead = false
  const reads = jest.fn(async ({ fileId }: { fileId: string }) => {
    const served = fileId === secondSource.ref ? secondSource : source
    const invalid = served === secondSource ? secondChanged : fileChanged
    if (changeOnNextRead) { changeOnNextRead = false; head = { ...head, revision: asRevision(head.revision + 1) } }
    return jsonAnswer({ fileId: served.ref, name: served.name, page: served.page, pageCount: 2, format: 'pdf', width: 120, height: 100,
      imageUrl: '/drawing.png', lineworkUrl: null, sourceDigest: invalid ? `sha256:${'b'.repeat(64)}` : served.sourceDigest })
  })
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: {
    pageInfo: reads, candidates: async () => jsonAnswer({ files: [] }), linework: async () => jsonAnswer({ segments: [] }),
  } })
  const submit = jest.fn<ReturnType<SubmitCommand>, Parameters<SubmitCommand>>((command) => {
    const outcome = planCommit(head, [], { command, baseRevision: head.revision, actor: { id: 'person', name: 'Person', kind: 'human' }, idempotencyKey: 'fixture-proposal' })
    if (!outcome.ok) return outcome.error.message
    head = outcome.model
    return null
  })
  function Subject({ working }: { readonly working: ModelState }) {
    const container = useMutinyPortalContainer()
    return <PortalContainerProvider container={container}><EditorHostProvider host={host}>
      <QuantityHandoffButton projectId="demo" model={working} submit={submit} editBlocked={null}
        scheduleHeading={{ viewId: view.id, readConfirmed: () => head }} />
    </EditorHostProvider></PortalContainerProvider>
  }
  const fixture = (working: ModelState) => <MutinyThemeProvider colorScheme={theme} data-testid="proposal-theme"><Subject working={working} /></MutinyThemeProvider>
  const mounted = render(fixture(initial))
  fireEvent.click(screen.getByRole('button', { name: 'Quantity handoff' }))
  fireEvent.click(screen.getByRole('button', { name: 'PDF measurements' }))
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  return {
    submit, reads, head: () => head, invalidate: () => { fileChanged = true }, invalidateSecond: () => { secondChanged = true }, changeOnVerify: () => { changeOnNextRead = true },
    savedNewRevision: () => { head = { ...head, revision: asRevision(head.revision + 1) }; mounted.rerender(fixture(head)) },
  }
}

async function preview() {
  fireEvent.click(await screen.findByRole('button', { name: 'Propose schedule heading' }))
  const panel = within(screen.getByRole('region', { name: 'PDF-cited schedule heading proposal' }))
  expect((panel.getByLabelText('Proposed column heading') as HTMLInputElement).value).toBe('')
  fireEvent.change(panel.getByLabelText('Schedule column'), { target: { value: 'mark' } })
  fireEvent.change(panel.getByLabelText('Proposed column heading'), { target: { value: 'Reviewed tag' } })
  fireEvent.click(panel.getByRole('button', { name: 'Preview heading change' }))
  expect(panel.getByText('Old tag')).toBeTruthy()
  expect(panel.getByText('Reviewed tag')).toBeTruthy()
  expect(panel.getByText(/Coordination plan.pdf · page 2 · sha256:/)).toBeTruthy()
  return panel
}

it.each(['light', 'dark'] as const)('shows exact evidence and only sends one explicit revision-guarded heading change in %s', async (theme) => {
  const { submit, head, reads } = show(theme)
  expect(screen.getByTestId('proposal-theme').getAttribute('data-mutiny-scheme')).toBe(theme)
  const panel = await preview()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(model)
  const before = reads.mock.calls.length
  fireEvent.click(panel.getByRole('button', { name: 'Approve heading change' }))
  expect(await panel.findByText(/Heading change sent for saving/)).toBeTruthy()
  expect(reads.mock.calls.length - before).toBe(2)
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith({ type: 'edit_schedule', viewId: 'v', steps: [{ op: 'rename_column', columnId: 'mark', heading: 'Reviewed tag', expectedRevision: 8 }] },
    'Change reviewed schedule heading')
  expect(head().elements.v).toMatchObject({ props: { scheduleV2: { ...definition, columns: [{ ...definition.columns[0], heading: 'Reviewed tag' }, definition.columns[1]] } } })
  expect(head().elements.u).toBe(drawing)
})

it('retains the saved heading on dismissal or a bad source before approval', async () => {
  const { submit, head, invalidate } = show('light')
  const first = await preview()
  fireEvent.click(first.getByRole('button', { name: 'Dismiss proposal' }))
  expect(submit).not.toHaveBeenCalled()
  expect(first.queryByText('Reviewed tag')).toBeNull()
  const second = await preview()
  invalidate()
  fireEvent.click(second.getByRole('button', { name: 'Approve heading change' }))
  expect(await second.findByText(/Source not verified. Nothing was sent/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(model)
})

it('does not open a proposal for a citation whose pinned source could not be verified', async () => {
  const { submit, head } = show('light', model, true)
  expect(await screen.findByText('Cited source unavailable')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Propose schedule heading' })).toBeNull()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(model)
})

it('refuses a saved model revision that moves while the source is being rechecked', async () => {
  const { submit, head, changeOnVerify } = show('dark')
  const panel = await preview()
  changeOnVerify()
  fireEvent.click(panel.getByRole('button', { name: 'Approve heading change' }))
  expect(await panel.findByText(/The saved model or citation changed.*Nothing was sent/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(head().elements.v).toBe(view)
})

it('disables applying a preview after the displayed model revision changes', async () => {
  const { savedNewRevision, submit, head } = show('light')
  const panel = await preview()
  savedNewRevision()
  expect(await panel.findByText(/The saved model or citation changed. Preview again/)).toBeTruthy()
  expect((panel.getByRole('button', { name: 'Approve heading change' }) as HTMLButtonElement).disabled).toBe(true)
  expect(submit).not.toHaveBeenCalled()
  expect(head().elements.v).toBe(view)
})

async function reviewLegend() {
  fireEvent.click(await screen.findByRole('button', { name: 'Propose live legend change' }))
  const panel = within(screen.getByRole('region', { name: 'PDF-cited live legend proposal' }))
  expect(panel.getByRole('button', { name: 'Preview legend change' })).toBeDisabled()
  fireEvent.change(panel.getByLabelText('Saved live legend'), { target: { value: 'lg' } })
  expect(panel.getByLabelText('Proposed legend title')).toHaveValue('Original legend')
  fireEvent.change(panel.getByLabelText('Proposed legend title'), { target: { value: 'Reviewed legend' } })
  fireEvent.change(panel.getByLabelText('Legend quantities'), { target: { value: 'show' } })
  fireEvent.click(panel.getByRole('button', { name: 'Preview legend change' }))
  expect(within(panel.getByRole('region', { name: 'Before' })).getByText('ORIGINAL LEGEND')).toBeTruthy()
  expect(within(panel.getByRole('region', { name: 'After' })).getByText('REVIEWED LEGEND')).toBeTruthy()
  expect(panel.getByText('Quantities shown')).toBeTruthy()
  expect(panel.getByText(/A101 · Coordination · lg · Rev 8/)).toBeTruthy()
  return panel
}

it.each(['light', 'dark'] as const)('sends one native live legend edit after the exact citation is rechecked in %s', async (theme) => {
  const { submit, head, reads } = show(theme)
  expect(screen.getByTestId('proposal-theme')).toHaveAttribute('data-mutiny-scheme', theme)
  const panel = await reviewLegend()
  expect(head()).toBe(model)
  expect(submit).not.toHaveBeenCalled()
  const before = reads.mock.calls.length
  fireEvent.click(panel.getByRole('button', { name: 'Approve legend change' }))
  expect(await panel.findByText(/Legend change sent for saving/)).toBeTruthy()
  expect(reads.mock.calls.length - before).toBe(2)
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith(
    { type: 'edit_reviewed_legend', itemId: 'lg', sheetId: 's', expectedModelId: 'demo', expectedRevision: 8,
      underlayId: 'u', citationId: 'm', sourceDigest: source.sourceDigest, title: 'Reviewed legend', showQuantities: true },
    'Change reviewed live legend',
  )
  expect(head().revision).toBe(9)
  expect(head().elements.lg).toMatchObject({ block: {
    title: 'Reviewed legend', template: 'Reviewed legend', table: { kind: 'legend', showQuantities: true, groupBy: 'category' },
  }, points: legend.points })
  expect(head().elements.s).toBe(sheet)
  expect(head().elements.u).toBe(drawing)
  expect(head().elements.v).toBe(view)
})

it('makes no write when a legend preview is dismissed or its source bytes change', async () => {
  const { submit, head, invalidate } = show('light')
  const first = await reviewLegend()
  fireEvent.click(first.getByRole('button', { name: 'Dismiss legend proposal' }))
  expect(submit).not.toHaveBeenCalled()
  const next = await reviewLegend()
  invalidate()
  fireEvent.click(next.getByRole('button', { name: 'Approve legend change' }))
  expect(await next.findByText(/Source not verified. Nothing was sent/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(model)
})

it('blocks a stale legend proposal both during asynchronous source recheck and at the kernel', async () => {
  const { submit, head, changeOnVerify } = show('dark')
  const result = previewCitedLegend(model, 'u', row, 'lg', 'Reviewed legend', true)
  if (typeof result === 'string') throw new Error(result)
  const panel = await reviewLegend()
  changeOnVerify()
  fireEvent.click(panel.getByRole('button', { name: 'Approve legend change' }))
  expect(await panel.findByText(/The saved model or citation changed.*Nothing was sent/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(head().elements.lg).toBe(legend)
  expect(executeCommand(head(), result.command)).toMatchObject({ ok: false, error: { code: 'stale_base' } })
  expect(executeCommand({ ...model, modelId: 'other' }, result.command)).toMatchObject({ ok: false, error: { code: 'stale_base' } })
})

it('rejects a stale page, omitted citation, wrong sheet and unchanged legend even at the command boundary', () => {
  const newer = { ...model, elements: { ...model.elements, u: { ...drawing, source: { ...source, page: 1 } } } }
  const omitted = { ...model, elements: { ...model.elements, u: { ...drawing, referenceMeasurements: [{ ...row, review: 'omitted' as const }] } } }
  const result = previewCitedLegend(model, 'u', row, 'lg', 'Reviewed legend', true)
  if (typeof result === 'string') throw new Error(result)
  expect(previewCitedLegend(newer, 'u', row, 'lg', 'New title', true)).toMatch(/Save and verify/)
  expect(previewCitedScheduleHeading(newer, 'v', 'u', row, 'mark', 'Changed')).toMatch(/exact accepted citation/)
  for (const blocked of [newer, omitted]) expect(executeCommand(blocked, result.command)).toMatchObject({ ok: false })
  expect(executeCommand(model, { ...result.command, sheetId: 'v' })).toMatchObject({ ok: false, error: { code: 'wrong_kind' } })
  expect(executeCommand(model, { ...result.command, title: 'ORIGINAL LEGEND', showQuantities: false })).toMatchObject({ ok: false })
  expect(model.elements.lg).toBe(legend)
})

it('does not plan a change from an unsaved review, unknown column, unchanged value or form', () => {
  const unchanged = canonicalJson(model)
  expect(previewCitedScheduleHeading(model, 'v', 'u', { ...row, reviewNote: 'not saved' }, 'mark', 'Changed')).toMatch(/exact accepted citation/)
  expect(previewCitedScheduleHeading(model, 'v', 'u', row, 'not-a-column', 'Changed')).toMatch(/existing column/)
  expect(previewCitedScheduleHeading(model, 'v', 'u', row, 'mark', 'Old tag')).toMatch(/same as the saved/)
  const form: ViewElement = { ...view, props: { scheduleV2: { ...definition, presentation: { kind: 'form', template: 'panel' } } } }
  expect(previewCitedScheduleHeading({ ...model, elements: { ...model.elements, v: form } }, 'v', 'u', row, 'mark', 'Changed')).toMatch(/existing column/)
  expect(canonicalJson(model)).toBe(unchanged)
})

function stageBatch() {
  fireEvent.click(screen.getByRole('button', { name: 'Propose headings from PDF pages' }))
  const panel = within(screen.getByRole('region', { name: 'PDF-cited schedule heading batch' }))
  function mapping(id: string, column: string, heading: string) {
    fireEvent.change(panel.getByLabelText('Batch PDF citation'), { target: { value: JSON.stringify([id, 'm']) } })
    fireEvent.change(panel.getByLabelText('Batch schedule column'), { target: { value: column } })
    fireEvent.change(panel.getByLabelText('Batch column heading'), { target: { value: heading } })
    fireEvent.click(panel.getByRole('button', { name: 'Add heading mapping' }))
  }
  mapping('u', 'mark', 'Reviewed tag')
  mapping('u2', 'name', 'Reviewed name')
  mapping('u2', 'alternate', 'Remove this mapping')
  fireEvent.click(panel.getByRole('button', { name: 'Remove mapping for alternate' }))
  fireEvent.click(panel.getByRole('button', { name: 'Preview heading batch' }))
  expect(panel.getByRole('list', { name: 'Reviewed heading changes' }).childElementCount).toBe(2)
  expect(panel.queryByText(/Remove this mapping/)).toBeNull()
  return panel
}

it.each(['light', 'dark'] as const)('reviews selected headings from two pinned pages and writes one atomic command in %s', async (theme) => {
  const { submit, head } = show(theme, batchModel)
  const panel = stageBatch()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(batchModel)
  fireEvent.click(panel.getByRole('button', { name: 'Approve heading batch' }))
  expect(await panel.findByText(/Batch sent for saving/)).toBeTruthy()
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith({ type: 'edit_schedule', viewId: 'v', steps: [
    { op: 'rename_column', columnId: 'mark', heading: 'Reviewed tag', expectedRevision: 8 },
    { op: 'rename_column', columnId: 'name', heading: 'Reviewed name', expectedRevision: 8 },
  ] }, 'Change reviewed schedule headings')
  expect(head().elements.v).toMatchObject({ props: { scheduleV2: { columns: [
    { ...batchDefinition.columns[0], heading: 'Reviewed tag' }, { ...batchDefinition.columns[1], heading: 'Reviewed name' }, batchDefinition.columns[2],
  ] } } })
  expect(head().elements.u).toBe(drawing)
  expect(head().elements.u2).toBe(secondDrawing)
  expect(head().elements.lg).toBe(legend)
})

it('does not send the first heading when the second source was replaced after preview', async () => {
  const { submit, head, invalidateSecond } = show('light', batchModel)
  const panel = stageBatch()
  invalidateSecond()
  fireEvent.click(panel.getByRole('button', { name: 'Approve heading batch' }))
  expect(await panel.findByText(/A selected source was not verified. Nothing was sent/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(batchModel)
})

function stageMixed() {
  fireEvent.click(screen.getByRole('button', { name: 'Propose headings from PDF pages' }))
  const panel = within(screen.getByRole('region', { name: 'PDF-cited schedule heading batch' }))
  fireEvent.change(panel.getByLabelText('Batch PDF citation'), { target: { value: JSON.stringify(['u', 'm']) } })
  fireEvent.change(panel.getByLabelText('Batch schedule column'), { target: { value: 'mark' } })
  fireEvent.change(panel.getByLabelText('Batch column heading'), { target: { value: 'Reviewed tag' } })
  fireEvent.click(panel.getByRole('button', { name: 'Add heading mapping' }))
  fireEvent.click(panel.getByRole('button', { name: 'Include a live legend in this batch' }))
  fireEvent.change(panel.getByLabelText('Batch legend PDF citation'), { target: { value: JSON.stringify(['u2', 'm']) } })
  fireEvent.change(panel.getByLabelText('Batch live legend'), { target: { value: 'lg' } })
  fireEvent.change(panel.getByLabelText('Batch legend title'), { target: { value: 'Reviewed legend' } })
  fireEvent.change(panel.getByLabelText('Batch legend quantities'), { target: { value: 'show' } })
  fireEvent.click(panel.getByRole('button', { name: 'Preview schedule and legend batch' }))
  expect(panel.getByRole('group', { name: 'Reviewed legend changes' })).toHaveTextContent('ORIGINAL LEGEND → REVIEWED LEGEND')
  expect(panel.getByRole('group', { name: 'Reviewed legend changes' })).toHaveTextContent('Schedule detail.pdf · page 1')
  return panel
}

it.each(['light', 'dark'] as const)('commits only the mapped heading and selected legend in one revision in %s', async (theme) => {
  const otherLegend: DrawingItem = { ...legend, id: asElementId('other'), block: { ...legend.block!, title: 'Unselected legend' } }
  const saved: ModelState = { ...batchModel, elements: { ...batchModel.elements, other: otherLegend } }
  const { submit, head } = show(theme, saved)
  const panel = stageMixed()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(saved)
  fireEvent.click(panel.getByRole('button', { name: 'Approve schedule and legend batch' }))
  expect(await panel.findByText(/Batch sent for saving/)).toBeTruthy()
  expect(submit).toHaveBeenCalledTimes(1)
  const proposed = submit.mock.calls[0]![0]
  expect(proposed).toMatchObject({ type: 'batch_edits', commands: [
    { type: 'edit_schedule', viewId: 'v', steps: [{ op: 'rename_column', columnId: 'mark', heading: 'Reviewed tag' }] },
    { type: 'edit_reviewed_legend', itemId: 'lg', title: 'Reviewed legend', showQuantities: true, sourceDigest: secondSource.sourceDigest, expectedRevision: 8 },
  ] })
  expect(head().revision).toBe(9)
  expect(head().elements.v).toMatchObject({ props: { scheduleV2: { columns: [
    { ...batchDefinition.columns[0], heading: 'Reviewed tag' }, batchDefinition.columns[1], batchDefinition.columns[2],
  ] } } })
  expect(head().elements.lg).toMatchObject({ block: { title: 'Reviewed legend', table: { showQuantities: true } } })
  expect(head().elements.other).toBe(otherLegend)
  expect(head().elements.s).toBe(sheet)
  const omitted: ModelState = { ...saved, elements: { ...saved.elements, u2: { ...secondDrawing, referenceMeasurements: [{ ...secondRow, review: 'omitted' }] } } }
  expect(executeCommand(omitted, proposed)).toMatchObject({ ok: false })
  expect(omitted.elements.v).toBe(saved.elements.v)
})

it('does not send the heading when just the independently selected legend PDF changes after preview', async () => {
  const { submit, head, invalidateSecond } = show('light', batchModel)
  const panel = stageMixed()
  invalidateSecond()
  fireEvent.click(panel.getByRole('button', { name: 'Approve schedule and legend batch' }))
  expect(await panel.findByText(/A selected source was not verified. Nothing was sent/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(head()).toBe(batchModel)
})
