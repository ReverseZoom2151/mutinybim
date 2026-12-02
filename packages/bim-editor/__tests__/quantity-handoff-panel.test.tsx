/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { DEFAULT_SETTINGS, asRevision, asElementId, type DrawingUnderlay, type ModelState, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'
import { QuantityHandoffButton } from '../src/editor/schedules/QuantityHandoff'
import { observeReferencePdfs } from '../src/editor/spaces/reference-pdf'

jest.mock('../src/editor/spaces/reference-pdf')

const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const emptyModel: ModelState = { modelId: 'demo', revision: asRevision(8), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
beforeEach(() => { jest.mocked(observeReferencePdfs).mockResolvedValue(new Map()) })

function Subject({ model = emptyModel, submit = jest.fn() }: { model?: ModelState; submit?: () => null }) {
  const container = useMutinyPortalContainer()
  return <PortalContainerProvider container={container}><EditorHostProvider host={host}>
    <QuantityHandoffButton projectId="demo" model={model} submit={submit} editBlocked={null} />
  </EditorHostProvider></PortalContainerProvider>
}

it.each(['light', 'dark'] as const)('preflights declared scope and reports an unavailable PDF source in %s', async (colorScheme) => {
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="handoff-theme"><Subject /></MutinyThemeProvider>)
  expect(screen.getByTestId('handoff-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  fireEvent.click(screen.getByRole('button', { name: 'Quantity handoff' }))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Download quantity snapshot (JSON)' })).toBeTruthy())
  expect(screen.getByText(/No scope declared/)).toBeTruthy()
  fireEvent.change(screen.getByRole('textbox', { name: 'Expected quantity' }), { target: { value: 'Perimeter insulation' } })
  fireEvent.click(screen.getByRole('button', { name: 'Add scope item' }))
  expect(screen.getByText('Perimeter insulation')).toBeTruthy()
  expect(screen.getByText('uncovered')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'PDF measurements' }))
  expect(screen.getByText(/No PDF underlays/)).toBeTruthy()
})

it.each(['light', 'dark'] as const)('shows both accepted duplicate candidates without rewriting evidence or disabling export in %s', async (colorScheme) => {
  const digest = `sha256:${'f'.repeat(64)}`
  const id = asElementId('underlay')
  const source = { format: 'pdf', page: 1, provider: 'local', ref: 'synthetic', name: 'Synthetic plan.pdf', sourceDigest: digest } as const
  const calibration = { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 100, y: 100 }, mmPerUnit: 50, rotationDeg: 90, method: 'two_points' } as const
  const first: ReferenceMeasurement = {
    id: 'm1', label: 'Pipe from plan', kind: 'length', source, calibration,
    pageSize: { x: 190, y: 100 }, points: [{ x: 20, y: 20 }, { x: 110, y: 20 }],
    quantity: { kind: 'length', value: 4.5 }, review: 'accepted', reviewNote: 'Original accepted report',
  }
  const second: ReferenceMeasurement = { ...first, id: 'm2', label: 'Repeated pipe trace', points: [{ x: 40, y: 20 }, { x: 110, y: 20 }], quantity: { kind: 'length', value: 3.5 } }
  const underlay: DrawingUnderlay = { id, kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'), source, calibration,
    referenceMeasurements: [first, second, { ...second, id: 'extra', label: 'Pending trace', review: 'pending' }] }
  const submit = jest.fn(() => null)
  jest.mocked(observeReferencePdfs).mockResolvedValue(new Map([[id, digest]]))
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="handoff-theme">
    <Subject model={{ ...emptyModel, elements: { [id]: underlay } }} submit={submit} />
  </MutinyThemeProvider>)
  expect(screen.getByTestId('handoff-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  fireEvent.click(screen.getByRole('button', { name: 'Quantity handoff' }))
  expect(await screen.findByRole('region', { name: 'Possible duplicate PDF measurements' })).toBeTruthy()
  expect(screen.getByText('Pipe from plan · Repeated pipe trace')).toBeTruthy()
  expect(screen.getByText('Shared path segment')).toBeTruthy()
  expect(screen.getByText('2 PDF accepted')).toBeTruthy()
  expect(screen.queryByText(/Pending trace · (Pipe from plan|Repeated pipe trace)/)).toBeNull()
  expect((screen.getByRole('button', { name: 'Download quantity snapshot (JSON)' }) as HTMLButtonElement).disabled).toBe(false)
  expect(submit).not.toHaveBeenCalled()
  expect(underlay.referenceMeasurements?.map((row) => row.review)).toEqual(['accepted', 'accepted', 'pending'])
})
