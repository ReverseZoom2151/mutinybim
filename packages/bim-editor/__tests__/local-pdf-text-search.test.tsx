/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readReferencePdf } from '../src/editor/spaces/reference-pdf'
import { readLocalPdfText } from '../src/editor/spaces/local-pdf-text'

jest.mock('../src/editor/spaces/reference-pdf')
jest.mock('../src/editor/spaces/local-pdf-text', () => ({
  ...jest.requireActual('../src/editor/spaces/local-pdf-text'),
  readLocalPdfText: jest.fn(),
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
  jest.mocked(readLocalPdfText).mockReset()
  jest.mocked(readReferencePdf).mockResolvedValue({
    digest, blob: new Blob(['synthetic'], { type: 'image/png' }),
    info: { fileId: pinned.ref, name: pinned.name, format: 'pdf', page: pinned.page, pageCount: 2, width: 120, height: 100, imageUrl: '/synthetic.png', lineworkUrl: null },
  })
})

it.each(['light', 'dark'] as const)('shows a source-linked text run and locates only a valid anchor in %s', async (colorScheme) => {
  jest.mocked(readLocalPdfText).mockResolvedValue({ coverage: 'read', pin: pinned, pageSize, runs: [
    { text: 'Panel LP-1', anchor: { x: 45, y: 70 } }, { text: 'Panel A-1', anchor: { x: 30, y: 80 } }, { text: 'LP-1 diagram note' },
  ] })
  const { submit, search } = show(colorScheme)
  expect(screen.getByTestId('search-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  const query = await search.findByLabelText('Find text on the pinned PDF page')
  expect(readLocalPdfText).toHaveBeenCalledWith(sample, pinned, expect.any(AbortSignal))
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
  expect(search.queryByLabelText('Find text on the pinned PDF page')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it('does not imply an image-only page was searched', async () => {
  jest.mocked(readLocalPdfText).mockResolvedValue({ coverage: 'no-embedded-text', pin: pinned, pageSize, runs: [] })
  const { search } = show('light')
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  expect(await search.findByText(/Image-only or outlined text was not searched/)).toBeTruthy()
  expect(search.queryByLabelText('Find text on the pinned PDF page')).toBeNull()
})

it('offers a page citation without a location action when the preview or its size does not match', async () => {
  jest.mocked(readLocalPdfText).mockResolvedValue({ coverage: 'partial', pin: pinned, pageSize: { x: 122, y: 100 }, runs: [
    { text: 'Fan outline', anchor: { x: 45, y: 70 } },
  ] })
  const { search } = show('light')
  fireEvent.change(search.getByLabelText('Original pinned PDF from this device'), { target: { files: [sample] } })
  const query = await search.findByLabelText('Find text on the pinned PDF page')
  fireEvent.change(query, { target: { value: 'fan' } })
  expect(search.getByText('Read partially')).toBeTruthy()
  expect(search.getByText(/Coordination plan\.pdf · page 2/)).toBeTruthy()
  expect(search.queryByRole('button', { name: /Locate text/ })).toBeNull()
  fireEvent.change(query, { target: { value: 'absent' } })
  expect(search.getByText('No matches in the part of the text that was read.')).toBeTruthy()
})

it('leaves a preview-only pin unread', async () => {
  const { search } = show('light', { ...underlay, source: { ...underlay.source, sourceDigest: `preview-${digest}` } })
  expect(await search.findByText(/A rendered page preview cannot verify PDF text/)).toBeTruthy()
  expect(search.queryByLabelText('Original pinned PDF from this device')).toBeNull()
  expect(readLocalPdfText).not.toHaveBeenCalled()
})
