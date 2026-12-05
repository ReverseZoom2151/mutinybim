/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import {
  DEFAULT_SETTINGS, asElementId, asRevision, canonicalJson, planCommit, type DrawingUnderlay, type ModelState,
  type ReferenceMeasurement, type ScheduleDefinitionV2, type ViewElement,
} from '@permitzip/bim-kernel'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { QuantityHandoffButton } from '../src/editor/schedules/QuantityHandoff'
import { previewCitedScheduleHeading } from '../src/editor/schedules/cited-schedule-heading'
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
const model: ModelState = { modelId: 'demo', revision: asRevision(8), elements: { v: view, u: drawing }, connections: [], settings: DEFAULT_SETTINGS }
const previousFetch = globalThis.fetch
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:verified' })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })
beforeEach(() => {
  globalThis.fetch = jest.fn(async () => ({ ok: true, blob: async () => new Blob(['fixture'], { type: 'image/png' }) } as Response))
})
afterAll(() => { globalThis.fetch = previousFetch })

function show(theme: 'light' | 'dark', initial = model, missingOriginal = false) {
  let head = initial, fileChanged = missingOriginal, changeOnNextRead = false
  const reads = jest.fn(async () => {
    if (changeOnNextRead) { changeOnNextRead = false; head = { ...head, revision: asRevision(head.revision + 1) } }
    return jsonAnswer({ fileId: source.ref, name: source.name, page: source.page, pageCount: 2, format: 'pdf', width: 120, height: 100,
      imageUrl: '/drawing.png', lineworkUrl: null, sourceDigest: fileChanged ? `sha256:${'b'.repeat(64)}` : source.sourceDigest })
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
    submit, reads, head: () => head, invalidate: () => { fileChanged = true }, changeOnVerify: () => { changeOnNextRead = true },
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

it('does not plan a change from an unsaved review, unknown column, unchanged value or form', () => {
  const unchanged = canonicalJson(model)
  expect(previewCitedScheduleHeading(model, 'v', 'u', { ...row, reviewNote: 'not saved' }, 'mark', 'Changed')).toMatch(/exact accepted citation/)
  expect(previewCitedScheduleHeading(model, 'v', 'u', row, 'not-a-column', 'Changed')).toMatch(/existing column/)
  expect(previewCitedScheduleHeading(model, 'v', 'u', row, 'mark', 'Old tag')).toMatch(/same as the saved/)
  const form: ViewElement = { ...view, props: { scheduleV2: { ...definition, presentation: { kind: 'form', template: 'panel' } } } }
  expect(previewCitedScheduleHeading({ ...model, elements: { ...model.elements, v: form } }, 'v', 'u', row, 'mark', 'Changed')).toMatch(/existing column/)
  expect(canonicalJson(model)).toBe(unchanged)
})
