/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readReferencePdf } from '../src/editor/spaces/reference-pdf'
import { readLocalPdfTextPages } from '../src/editor/spaces/local-pdf-text'

jest.mock('../src/editor/spaces/reference-pdf')
jest.mock('../src/editor/spaces/local-pdf-text', () => ({
  ...jest.requireActual('../src/editor/spaces/local-pdf-text'),
  readLocalPdfTextPages: jest.fn(),
}))

const digest = `sha256:${'f'.repeat(64)}`
const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const pageSize = { x: 120, y: 100 }
const pinned = { ref: 'reviewed', name: 'Coordination plan.pdf', page: 2, digest }
const underlay: DrawingUnderlay = {
  id: asElementId('underlay'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
  source: { format: 'pdf', page: pinned.page, provider: 'local', ref: pinned.ref, name: pinned.name, sourceDigest: digest },
}
const sample = new File(['matching local PDF'], 'local.pdf', { type: 'application/pdf' })
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:verified' })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })

function show(colorScheme: 'light' | 'dark', drawing = underlay) {
  const submit = jest.fn(() => null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="search-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={drawing} submit={submit} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>)
  return { submit, search: within(screen.getByRole('region', { name: 'Local PDF text search' })) }
}

beforeEach(() => {
  jest.mocked(readLocalPdfTextPages).mockReset()
  jest.mocked(readReferencePdf).mockResolvedValue({
    digest, blob: new Blob(['synthetic'], { type: 'image/png' }),
    info: { fileId: pinned.ref, name: pinned.name, format: 'pdf', page: pinned.page, pageCount: 2, width: 120, height: 100, imageUrl: '/synthetic.png', lineworkUrl: null },
  })
})

it.each(['light', 'dark'] as const)('shows a source-linked text run and locates only a valid anchor in %s', async (colorScheme) => {
  jest.mocked(readLocalPdfTextPages).mockResolvedValue([{ coverage: 'read', pin: pinned, pageSize, runs: [
    { text: 'Panel LP-1', anchor: { x: 45, y: 70 } }, { text: 'Panel A-1', anchor: { x: 30, y: 80 } }, { text: 'LP-1 diagram note' },
  ] }])
  const { submit, search } = show(colorScheme)
  expect(screen.getByTestId('search-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  const query = await search.findByLabelText('Find text on the selected PDF pages')
  expect(readLocalPdfTextPages).toHaveBeenCalledWith(sample, pinned, [2], expect.any(AbortSignal))
  fireEvent.change(query, { target: { value: 'lp-1' } })
  expect(search.getByText('2 matching text runs')).toBeTruthy()
  expect(search.getByText('Coordination plan.pdf · page 2 · page citation only')).toBeTruthy()
  expect(search.queryByRole('button', { name: 'Locate text match 2 on the verified page' })).toBeNull()
  fireEvent.click(await search.findByRole('button', { name: 'Locate text match 1 on the verified page' }))
  const origin = screen.getByTestId('pdf-text-origin')
  expect(origin.getAttribute('cx')).toBe('45')
  expect(origin.getAttribute('cy')).toBe('30')
  fireEvent.click(search.getByRole('button', { name: 'Clear local text' }))
  expect(screen.queryByTestId('pdf-text-origin')).toBeNull()
  expect(search.queryByLabelText('Find text on the selected PDF pages')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it('does not imply an image-only page was searched', async () => {
  jest.mocked(readLocalPdfTextPages).mockResolvedValue([{ coverage: 'no-embedded-text', pin: pinned, pageSize, runs: [] }])
  const { search } = show('light')
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  expect(await search.findByText(/Image-only or outlined text was not searched/)).toBeTruthy()
  expect(search.queryByLabelText('Find text on the selected PDF pages')).toBeNull()
})

it('offers a page citation without a location action when the preview or its size does not match', async () => {
  jest.mocked(readLocalPdfTextPages).mockResolvedValue([{ coverage: 'partial', pin: pinned, pageSize: { x: 122, y: 100 }, runs: [
    { text: 'Fan outline', anchor: { x: 45, y: 70 } },
  ] }])
  const { search } = show('light')
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  const query = await search.findByLabelText('Find text on the selected PDF pages')
  fireEvent.change(query, { target: { value: 'fan' } })
  expect(search.getByText('Read partially')).toBeTruthy()
  expect(search.getByText(/Coordination plan\.pdf · page 2/)).toBeTruthy()
  expect(search.queryByRole('button', { name: /Locate text/ })).toBeNull()
  fireEvent.change(query, { target: { value: 'absent' } })
  expect(search.getByText(/No matches in the part of the text that was read/)).toBeTruthy()
})

it('leaves a preview-only pin unread', async () => {
  const { search } = show('light', { ...underlay, source: { ...underlay.source, sourceDigest: `preview-${digest}` } })
  expect(await search.findByText(/A rendered page preview cannot verify PDF text/)).toBeTruthy()
  expect(search.queryByLabelText('Original pinned PDF from this device')).toBeNull()
  expect(readLocalPdfTextPages).not.toHaveBeenCalled()
})

it('searches explicitly selected pages across one pinned revision without offering an anchor on a different page', async () => {
  jest.mocked(readLocalPdfTextPages).mockResolvedValue([
    { coverage: 'read', pin: { ...pinned, page: 1 }, pageSize, runs: [{ text: 'Door A-10', anchor: { x: 30, y: 40 } }] },
    { coverage: 'read', pin: pinned, pageSize, runs: [{ text: 'Door B-10', anchor: { x: 60, y: 80 } }] },
    { coverage: 'not-read', pin: { ...pinned, page: 3 }, reason: 'Missing page.' },
  ])
  const { submit, search } = show('light')
  fireEvent.change(search.getByLabelText('PDF pages to search'), { target: { value: '1, 2, 3' } })
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  const query = await search.findByLabelText('Find text on the selected PDF pages')
  expect(readLocalPdfTextPages).toHaveBeenCalledWith(sample, pinned, [1, 2, 3], expect.any(AbortSignal))
  fireEvent.change(query, { target: { value: 'door' } })
  expect(search.getByText('2 matching text runs')).toBeTruthy()
  expect(search.getByText(/Coordination plan.pdf · page 1/)).toBeTruthy()
  expect(search.getByText(/Coordination plan.pdf · page 2/)).toBeTruthy()
  expect(search.queryByRole('button', { name: 'Locate text match 1 on the verified page' })).toBeNull()
  fireEvent.click(search.getByRole('button', { name: 'Locate text match 2 on the verified page' }))
  expect(screen.getByTestId('pdf-text-origin').getAttribute('cx')).toBe('60')
  fireEvent.change(query, { target: { value: 'absent' } })
  expect(search.getByText(/Some selected pages were not fully searched/)).toBeTruthy()
  expect(search.getByText(/Missing page/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
})

it('rejects invalid page selectors before touching the local file', () => {
  const { search } = show('dark')
  fireEvent.change(search.getByLabelText('PDF pages to search'), { target: { value: '1, -3' } })
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  expect(search.getByText(/Provide up to 12 positive page numbers/)).toBeTruthy()
  expect(readLocalPdfTextPages).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('searches explicitly opened current and historical byte pins together in %s', async (scheme) => {
  const prior = { ...pinned, ref: 'historical', name: 'Coordination original.pdf', page: 1, digest: `sha256:${'a'.repeat(64)}` }
  const history: ReferenceMeasurement = {
    id: 'm', label: 'Retained evidence', kind: 'count', review: 'accepted', pageSize, points: [{ x: 25, y: 25 }], quantity: { kind: 'count', value: 1 },
    calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, rotationDeg: 0, mmPerUnit: 50, method: 'two_points' },
    source: { ref: prior.ref, name: prior.name, format: 'pdf', provider: 'local', page: prior.page, sourceDigest: prior.digest },
  }
  jest.mocked(readLocalPdfTextPages).mockImplementation(async (_file, wanted) => [{
    coverage: 'read', pin: wanted, pageSize, runs: [{ text: wanted.ref === prior.ref ? 'Panel old note' : 'Panel new note', anchor: { x: 35, y: 70 } }],
  }])
  const { search, submit } = show(scheme, { ...underlay, referenceMeasurements: [history] })
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  expect(await search.findByLabelText('Find text on the selected PDF pages')).toBeTruthy()
  const select = search.getByLabelText('Pinned PDF revision to search')
  const original = within(select).getByRole('option', { name: /Coordination original.pdf/ }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: original.value } })
  expect((search.getByLabelText('PDF pages to search') as HTMLInputElement).value).toBe('1')
  const originalFile = new File(['historical synthetic PDF'], 'historical.pdf', { type: 'application/pdf' })
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [originalFile] } })
  expect(await search.findByText(/Coordination original.pdf.*Page 1/)).toBeTruthy()
  expect(readLocalPdfTextPages).toHaveBeenNthCalledWith(1, sample, pinned, [2], expect.any(AbortSignal))
  expect(readLocalPdfTextPages).toHaveBeenNthCalledWith(2, originalFile, prior, [1], expect.any(AbortSignal))
  fireEvent.change(search.getByLabelText('Find text on the selected PDF pages'), { target: { value: 'panel' } })
  expect(search.getByText('2 matching text runs')).toBeTruthy()
  expect(search.getByText('Panel old note')).toBeTruthy()
  expect(search.getByText('Panel new note')).toBeTruthy()
  expect(search.getByText(`Pinned revision ${prior.digest}`)).toBeTruthy()
  expect(search.getAllByRole('button', { name: /Locate text match/ })).toHaveLength(1)
  fireEvent.click(search.getByRole('button', { name: 'Clear local text' }))
  expect(search.queryByText('Panel old note')).toBeNull()
  expect(search.queryByText('Panel new note')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})
