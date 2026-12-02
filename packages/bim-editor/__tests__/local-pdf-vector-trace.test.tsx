/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readReferencePdf } from '../src/editor/spaces/reference-pdf'
import { readLocalPdfVector, type VectorTraceSuggestion } from '../src/editor/spaces/local-pdf-vector'
import type { SubmitCommand } from '../src/editor/views-sheets/types'

jest.mock('../src/editor/spaces/reference-pdf')
jest.mock('../src/editor/spaces/local-pdf-vector', () => ({ readLocalPdfVector: jest.fn() }))

const digest = `sha256:${'f'.repeat(64)}`
const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const pageSize = { x: 120, y: 100 }
const pinned = { ref: 'reviewed', name: 'Coordination plan.pdf', page: 2, digest }
const underlay: DrawingUnderlay = {
  id: asElementId('underlay'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
  source: { format: 'pdf', page: pinned.page, provider: 'local', ref: pinned.ref, name: pinned.name, sourceDigest: digest },
  calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, mmPerUnit: 50, rotationDeg: 0, method: 'two_points' },
}
const suggestion: VectorTraceSuggestion = { coverage: 'suggestion', pin: pinned, pageSize, points: [{ x: 20, y: 30 }, { x: 60, y: 50 }] }
const file = new File(['matching local PDF'], 'local.pdf', { type: 'application/pdf' })
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:verified' })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })

function show(colorScheme: 'light' | 'dark', drawing = underlay, editBlocked: string | null = null) {
  const submit = jest.fn<ReturnType<SubmitCommand>, Parameters<SubmitCommand>>(() => null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="vector-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={drawing} submit={submit} editBlocked={editBlocked} />
  </EditorHostProvider></MutinyThemeProvider>)
  return { submit, trace: within(screen.getByRole('region', { name: 'Local PDF vector trace' })) }
}

beforeEach(() => {
  jest.mocked(readLocalPdfVector).mockReset()
  jest.mocked(readReferencePdf).mockReset()
  jest.mocked(readReferencePdf).mockResolvedValue({
    digest, blob: new Blob(['synthetic'], { type: 'image/png' }),
    info: { fileId: pinned.ref, name: pinned.name, format: 'pdf', page: pinned.page, pageCount: 2, width: 120, height: 100, imageUrl: '/synthetic.png', lineworkUrl: null },
  })
})

it.each(['light', 'dark'] as const)('shows exact pin and transfers only a deliberately staged vector into pending review in %s', async (scheme) => {
  jest.mocked(readLocalPdfVector).mockResolvedValue(suggestion)
  const { submit, trace } = show(scheme)
  expect(screen.getByTestId('vector-theme').getAttribute('data-mutiny-scheme')).toBe(scheme)
  fireEvent.change(trace.getByLabelText('Original pinned PDF for vector trace'), { target: { files: [file] } })
  expect(await trace.findByText('Vector suggestion · not recorded')).toBeTruthy()
  expect(trace.getByText(`Coordination plan.pdf · page 2 · ${digest}`)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
  expect(screen.queryByTestId('pdf-vector-suggestion')).toBeNull()
  fireEvent.click(await trace.findByRole('button', { name: 'Show trace on verified page' }))
  const mark = screen.getByTestId('pdf-vector-suggestion')
  expect(mark.getAttribute('points')).toBe('20,70 60,50')
  expect(mark.getAttribute('stroke-dasharray')).toBe('5 3')
  expect(submit).not.toHaveBeenCalled()
  const use = trace.getByRole('button', { name: 'Use endpoints in length draft' }) as HTMLButtonElement
  expect(use.disabled).toBe(false)
  fireEvent.click(use)
  expect((screen.getByLabelText('Measurement type') as HTMLSelectElement).value).toBe('length')
  expect(use.disabled).toBe(true)
  expect(submit).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Reviewed feeder trace' } })
  fireEvent.click(screen.getByRole('button', { name: 'Record for review' }))
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_reference_measurement', kind: 'length', points: suggestion.points, expectedDigest: digest,
    expectedMmPerUnit: 50, pageSize, label: 'Reviewed feeder trace',
  }), 'Record PDF measurement')
})

it('cannot overlay or use endpoints against another source or differently sized preview, or a read-only model', async () => {
  jest.mocked(readLocalPdfVector).mockResolvedValue({ ...suggestion, pageSize: { x: 125, y: 100 } })
  const { submit, trace } = show('light', underlay, 'Read only')
  const pick = () => fireEvent.change(trace.getByLabelText('Original pinned PDF for vector trace'), { target: { files: [file] } })
  pick()
  expect(await trace.findByText(/No matching verified preview/)).toBeTruthy()
  expect(trace.queryByRole('button', { name: 'Use endpoints in length draft' })).toBeNull()
  jest.mocked(readLocalPdfVector).mockResolvedValue({ ...suggestion, pin: { ...pinned, ref: 'another' } })
  pick()
  expect(await trace.findByText(/No matching verified preview/)).toBeTruthy()
  expect(trace.queryByRole('button', { name: 'Show trace on verified page' })).toBeNull()
  jest.mocked(readLocalPdfVector).mockResolvedValue(suggestion)
  pick()
  const use = await trace.findByRole('button', { name: 'Use endpoints in length draft' }) as HTMLButtonElement
  expect(use.disabled).toBe(true)
  expect(submit).not.toHaveBeenCalled()
})

it('never offers an original check from a preview-only pin', async () => {
  const { trace } = show('light', { ...underlay, source: { ...underlay.source, sourceDigest: `preview-${digest}` } })
  expect(await trace.findByText(/A verified original PDF hash is required/)).toBeTruthy()
  expect(trace.queryByLabelText('Original pinned PDF for vector trace')).toBeNull()
  expect(readLocalPdfVector).not.toHaveBeenCalled()
})
