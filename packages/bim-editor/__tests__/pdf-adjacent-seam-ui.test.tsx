/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay } from '@permitzip/bim-kernel'
import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { PdfRevisionComparison } from '../src/editor/spaces/PdfRevisionComparison'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'

const digest = `sha256:${'a'.repeat(64)}`
const pages = Object.freeze([1, 2, 3].map((page): DrawingUnderlay => ({
  id: asElementId(`u${page}`), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
  source: { format: 'pdf', page, provider: 'local', ref: 'paired', name: 'Drawings.pdf', sourceDigest: digest },
})))
const createUrl = jest.fn((blob: Blob) => `blob:example-${blob.size}`)
const previousFetch = globalThis.fetch
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createUrl })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: jest.fn() })

beforeEach(() => {
  createUrl.mockClear()
  globalThis.fetch = jest.fn(async (url: Parameters<typeof fetch>[0]) => ({
    ok: true, blob: async () => new Blob([String(url)], { type: 'image/png' }),
  } as Response))
})
afterAll(() => { globalThis.fetch = previousFetch })

function show(scheme: 'light' | 'dark', missingSecond = false) {
  const pageInfo = jest.fn(async ({ fileId, page }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) => jsonAnswer({
    fileId, name: 'Drawings.pdf', page, pageCount: 3, format: 'pdf', width: 120, height: 100, imageUrl: `/p${page}.png`, lineworkUrl: null,
    sourceDigest: missingSecond && page === 2 ? `sha256:${'c'.repeat(64)}` : digest,
  }))
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: {
    pageInfo, candidates: async () => jsonAnswer({ files: [] }), linework: async () => jsonAnswer({ segments: [] }),
  } })
  render(<MutinyThemeProvider colorScheme={scheme} data-testid="sheet-theme"><EditorHostProvider host={host}>
    <PdfRevisionComparison projectId="demo" underlays={pages} mode="adjacent" />
  </EditorHostProvider></MutinyThemeProvider>)
  return pageInfo
}

function choose(side: 'First' | 'Second' | 'Optional third', page: number) {
  const select = screen.getByLabelText(`${side} pinned sheet`)
  const option = within(select).getByRole('option', { name: new RegExp(`page ${page}`) }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: option.value } })
}

type CoordinateControls = Pick<typeof screen, 'getByLabelText' | 'getByRole'>

function pick(side: 'First' | 'Second', x: string, y: string, what: 'anchor' | 'seam point' = 'anchor', controls: CoordinateControls = screen) {
  fireEvent.change(controls.getByLabelText(`${side} ${what} x`), { target: { value: x } })
  fireEvent.change(controls.getByLabelText(`${side} ${what} y`), { target: { value: y } })
  fireEvent.click(controls.getByRole('button', { name: `Add ${side.toLowerCase()} ${what}` }))
}

it.each(['light', 'dark'] as const)('shows both pages of one PDF and tests a distinct seam point in %s', async (scheme) => {
  const original = JSON.stringify(pages)
  const pageInfo = show(scheme)
  expect(screen.getByTestId('sheet-theme').getAttribute('data-mutiny-scheme')).toBe(scheme)
  choose('First', 1); choose('Second', 1)
  expect(screen.getByText(/two different pinned pages/)).toBeTruthy()
  expect(pageInfo).not.toHaveBeenCalled()
  choose('Second', 2)
  await screen.findByRole('img', { name: 'First verified PDF preview' })
  expect(pageInfo.mock.calls.map(([p]) => p.page).sort()).toEqual([1, 1, 2, 2])
  pick('First', '100', '20'); pick('First', '100', '70')
  pick('Second', '20', '20'); pick('Second', '20', '70')
  const stitched = screen.getByRole('img', { name: 'Stitched PDF sheet preview' })
  expect(stitched.getAttribute('viewBox')).toBe('0 0 200 100')
  expect(stitched.querySelectorAll('image')).toHaveLength(2)
  expect(screen.getByText(/Second alignment anchor offset 0.00/)).toBeTruthy()
  expect(screen.getByText(/Seam not checked/)).toBeTruthy()
  pick('First', '100', '20', 'seam point')
  pick('Second', '28', '49', 'seam point')
  expect(screen.getByText(/Seam not checked.*at least 8 PDF points/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Clear first seam point' }))
  pick('First', '105', '45', 'seam point')
  expect(screen.getByText(/Seam mismatch.*5.00/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Clear second seam point' }))
  pick('Second', '25', '45', 'seam point')
  expect(screen.getByText(/Seam point within tolerance.*0.00/)).toBeTruthy()
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Download seam review' }))
    const blob = createUrl.mock.calls.find(([b]) => b.type === 'application/json')?.[0]
    const receipt = await new Promise<unknown>((resolve, reject) => {
      const read = new FileReader()
      read.onload = () => resolve(JSON.parse(String(read.result)))
      read.onerror = reject
      read.readAsText(blob!)
    })
    expect(receipt).toMatchObject({ schema: 'mutiny.pdf-adjacent-sheet-seam/1', status: 'comparison-only',
      first: { source: pages[0]!.source, seamPoint: { x: 105, y: 45 } }, second: { source: pages[1]!.source, seamPoint: { x: 25, y: 45 } },
      seamTolerancePt: 1, seam: { status: 'within-tolerance', offsetPt: 0 },
    })
  } finally { click.mockRestore() }
  fireEvent.click(screen.getByRole('button', { name: 'Undo second anchor' }))
  expect(screen.queryByRole('img', { name: 'Stitched PDF sheet preview' })).toBeNull()
  pick('Second', '20', '70')
  expect(screen.getByText(/Seam not checked/)).toBeTruthy()
  expect(JSON.stringify(pages)).toBe(original)
})

it('does not check a page with the wrong digest', async () => {
  show('light', true)
  choose('First', 1); choose('Second', 2)
  expect(await screen.findByText(/Seam not checked.*No other source was substituted/)).toBeTruthy()
  expect(screen.queryByLabelText('First anchor x')).toBeNull()
  expect(createUrl).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('composes and invalidates a three-sheet check in %s', async (scheme) => {
  const original = JSON.stringify(pages)
  show(scheme)
  choose('First', 1); choose('Second', 2); choose('Optional third', 2)
  expect(screen.getByText(/two different pinned pages/)).toBeTruthy()
  choose('Optional third', 3)
  const firstSeam = within(screen.getByRole('region', { name: 'First seam' }))
  const secondSeam = within(screen.getByRole('region', { name: 'Second seam' }))
  await firstSeam.findByRole('img', { name: 'First verified PDF preview' })
  await secondSeam.findByRole('img', { name: 'First verified PDF preview' })
  function fit(controls: CoordinateControls, secondSeamX: string) {
    pick('First', '100', '20', 'anchor', controls)
    pick('First', '100', '70', 'anchor', controls)
    pick('Second', '20', '20', 'anchor', controls)
    pick('Second', '20', '70', 'anchor', controls)
    pick('First', '105', '45', 'seam point', controls)
    pick('Second', secondSeamX, '45', 'seam point', controls)
    fireEvent.click(controls.getByRole('button', { name: 'Include checked fit' }))
  }
  fit(firstSeam, '25')
  expect(screen.queryByRole('img', { name: 'Three-sheet stitched PDF preview' })).toBeNull()
  fit(secondSeam, '30')
  const stitched = screen.getByRole('img', { name: 'Three-sheet stitched PDF preview' })
  expect(stitched.getAttribute('viewBox')).toBe('0 0 280 100')
  const images = stitched.querySelectorAll('image')
  expect(images).toHaveLength(3)
  expect(images[2]?.getAttribute('transform')).toBe('matrix(1 0 0 1 160 0)')
  expect(screen.getByText(/Seam 1: within tolerance. Offset 0.00 points. Paper overlap 4000.00/)).toBeTruthy()
  expect(screen.getByText(/Seam 2: mismatch. Offset 5.00 points. Paper overlap 4000.00/)).toBeTruthy()
  fireEvent.click(secondSeam.getByRole('button', { name: 'Clear second seam point' }))
  expect(screen.queryByRole('img', { name: 'Three-sheet stitched PDF preview' })).toBeNull()
  expect(JSON.stringify(pages)).toBe(original)
})
