/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readReferencePdf } from '../src/editor/spaces/reference-pdf'
import { readLocalPdfStrokes, readLocalPdfVector, type LocalVectorStrokes, type VectorTraceSuggestion } from '../src/editor/spaces/local-pdf-vector'
import type { SubmitCommand } from '../src/editor/views-sheets/types'

jest.mock('../src/editor/spaces/reference-pdf')
jest.mock('../src/editor/spaces/local-pdf-vector', () => ({ readLocalPdfVector: jest.fn(), readLocalPdfStrokes: jest.fn() }))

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
  const tree = (row: DrawingUnderlay) => <MutinyThemeProvider colorScheme={colorScheme} data-testid="vector-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={row} submit={submit} editBlocked={editBlocked} />
  </EditorHostProvider></MutinyThemeProvider>
  const mount = render(tree(drawing))
  return { submit, trace: within(screen.getByRole('region', { name: 'Local PDF vector trace' })), change: (row: DrawingUnderlay) => mount.rerender(tree(row)) }
}

beforeEach(() => {
  jest.mocked(readLocalPdfVector).mockReset()
  jest.mocked(readLocalPdfStrokes).mockReset()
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

const polyline: VectorTraceSuggestion = {
  ...suggestion, points: [{ x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 60 }, { x: 100, y: 80 }],
}

it('shows all polyline vertices and uses exactly one manual, pending record action', async () => {
  jest.mocked(readLocalPdfVector).mockResolvedValue(polyline)
  const { submit, trace } = show('dark')
  fireEvent.change(trace.getByLabelText('Original pinned PDF for vector trace'), { target: { files: [file] } })
  fireEvent.click(await trace.findByRole('button', { name: 'Show trace on verified page' }))
  expect(screen.getByTestId('pdf-vector-suggestion').getAttribute('points')).toBe('20,80 60,80 60,40 100,20')
  fireEvent.click(trace.getByRole('button', { name: 'Use 4 trace points in length draft' }))
  fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Reviewed open path' } })
  expect(submit).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Record for review' }))
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'record_reference_measurement', points: polyline.points }), 'Record PDF measurement')
})

it.each(['digest', 'page'] as const)('does not rebind a staged path or an in-flight record when the %s changes', async (changed) => {
  jest.mocked(readLocalPdfVector).mockResolvedValue(polyline)
  const { submit, trace, change } = show('light')
  fireEvent.change(trace.getByLabelText('Original pinned PDF for vector trace'), { target: { files: [file] } })
  fireEvent.click(await trace.findByRole('button', { name: 'Use 4 trace points in length draft' }))
  fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Original draft' } })
  const mockRead = jest.mocked(readReferencePdf)
  const original = await mockRead.mock.results[0]!.value
  let release!: (value: typeof original) => void
  mockRead.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
  fireEvent.click(screen.getByRole('button', { name: 'Record for review' }))
  const replacement = { ...underlay, source: { ...underlay.source, ...(changed === 'digest' ? { sourceDigest: `sha256:${'a'.repeat(64)}` } : { page: 1 }) } }
  mockRead.mockResolvedValue({ ...original, digest: replacement.source.sourceDigest!, info: { ...original.info, page: replacement.source.page! } })
  change(replacement)
  release(original)
  await screen.findByText(/Pick at least 2 points/u)
  expect((screen.getByRole('button', { name: 'Record for review' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.queryByTestId('pdf-vector-suggestion')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

const repeated: LocalVectorStrokes = { coverage: 'strokes', pin: pinned, pageSize, strokes: [
  { width: 1, points: [{ x: 5, y: 5 }, { x: 15, y: 5 }, { x: 15, y: 15 }] },
  { width: 1, points: [{ x: 40, y: 30 }, { x: 50, y: 30 }, { x: 50, y: 40 }] },
] }

it.each(['light', 'dark'] as const)('leaves repeated marks unselected until the exact exemplar is deliberately chosen in %s', async (scheme) => {
  jest.mocked(readLocalPdfStrokes).mockResolvedValue(repeated)
  const { submit } = show(scheme)
  const repeats = within(screen.getByRole('region', { name: 'Repeated PDF vector marks' }))
  fireEvent.change(repeats.getByLabelText('Original pinned PDF for repeated vector marks'), { target: { files: [file] } })
  const selection = await repeats.findByRole('combobox', { name: 'Vector exemplar' }) as HTMLSelectElement
  await waitFor(() => expect(selection.disabled).toBe(false))
  expect(selection.value).toBe('0')
  expect(repeats.queryByRole('button', { name: /marks in count draft/ })).toBeNull()
  fireEvent.change(selection, { target: { value: '2' } })
  fireEvent.click(await repeats.findByRole('button', { name: 'Show exact repeats on verified page' }))
  const marks = screen.getAllByTestId('pdf-vector-repeat')
  expect(marks.map((mark) => [mark.getAttribute('data-exemplar'), mark.querySelector('polyline')?.getAttribute('points')])).toEqual([
    ['false', '5,95 15,95 15,85'], ['true', '40,70 50,70 50,60'],
  ])
  fireEvent.click(repeats.getByRole('button', { name: 'Use 2 marks in count draft' }))
  expect(submit).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Reviewed marks only' } })
  fireEvent.click(screen.getByRole('button', { name: 'Record for review' }))
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'record_reference_measurement', kind: 'count',
    points: [{ x: 5, y: 5 }, { x: 40, y: 30 }], expectedDigest: digest, expectedPage: { provider: 'local', ref: pinned.ref, page: pinned.page } }), 'Record PDF measurement')
})

it('allows no count draft from an ambiguous mark group', async () => {
  jest.mocked(readLocalPdfStrokes).mockResolvedValue({ ...repeated, strokes: [...repeated.strokes, repeated.strokes[0]!] })
  const { submit } = show('light')
  const repeats = within(screen.getByRole('region', { name: 'Repeated PDF vector marks' }))
  fireEvent.change(repeats.getByLabelText('Original pinned PDF for repeated vector marks'), { target: { files: [file] } })
  const selection = await repeats.findByRole('combobox', { name: 'Vector exemplar' }) as HTMLSelectElement
  await waitFor(() => expect(selection.disabled).toBe(false))
  fireEvent.change(selection, { target: { value: '1' } })
  expect(await repeats.findByText('Ambiguous · no count suggested')).toBeTruthy()
  expect(repeats.queryByRole('button', { name: /marks in count draft/ })).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('shows exact angle evidence only after opt-in and does not auto-record in %s', async (scheme) => {
  const sample: LocalVectorStrokes = { ...repeated, strokes: [
    { width: 1, points: [{ x: 5, y: 5 }, { x: 21, y: 5 }, { x: 21, y: 12 }] },
    { width: 1, points: [{ x: 47, y: 30 }, { x: 47, y: 46 }, { x: 40, y: 46 }] },
  ] }
  jest.mocked(readLocalPdfStrokes).mockResolvedValue(sample)
  const { submit } = show(scheme)
  const repeats = within(screen.getByRole('region', { name: 'Repeated PDF vector marks' }))
  fireEvent.change(repeats.getByLabelText('Original pinned PDF for repeated vector marks'), { target: { files: [file] } })
  const choice = await repeats.findByRole('combobox', { name: 'Vector exemplar' }) as HTMLSelectElement
  await waitFor(() => expect(choice.disabled).toBe(false))
  fireEvent.change(choice, { target: { value: '1' } })
  expect(await repeats.findByText('No repeats suggested')).toBeTruthy()
  expect(repeats.queryByRole('list', { name: 'Exact matching orientations' })).toBeNull()
  fireEvent.click(repeats.getByRole('button', { name: 'Include right-angle rotations' }))
  const orientation = within(repeats.getByRole('list', { name: 'Exact matching orientations' }))
  expect(orientation.getByText('Stroke 1: translation')).toBeTruthy()
  expect(orientation.getByText('Stroke 2: 90 degrees')).toBeTruthy()
  fireEvent.click(repeats.getByRole('button', { name: 'Use 2 marks in count draft' }))
  expect(submit).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Measurement name'), { target: { value: 'Reviewed rotations' } })
  fireEvent.click(screen.getByRole('button', { name: 'Record for review' }))
  await waitFor(() => expect(submit).toHaveBeenCalledTimes(1))
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'record_reference_measurement', kind: 'count',
    points: [{ x: 5, y: 5 }, { x: 40, y: 46 }], expectedDigest: digest }), 'Record PDF measurement')
})
