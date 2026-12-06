/** @jest-environment jsdom */
import { Blob as NodeBlob } from 'node:buffer'
import { createHash, webcrypto } from 'node:crypto'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import type { UnderlayPageInfo } from '../src/contracts/bim/underlays/formats'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readPlacedReferencePdf, readReferenceCitation } from '../src/editor/spaces/reference-citation'

const digest = `sha256:${'a'.repeat(64)}`
const changed = `sha256:${'b'.repeat(64)}`
const pageSize = { x: 120, y: 100 }
const pinnedSource = { format: 'pdf', page: 2, provider: 'local', ref: 'historical', name: 'Approved plan.pdf', sourceDigest: digest } as const
const replacement = { ...pinnedSource, ref: 'replacement', name: 'Revised plan.pdf', page: 3, sourceDigest: changed } as const
const row: ReferenceMeasurement = Object.freeze({
  id: 'm1', label: 'Reviewed length', kind: 'length', source: pinnedSource, pageSize,
  calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, rotationDeg: 0, mmPerUnit: 50, method: 'two_points' },
  quantity: { kind: 'length', value: 1.58113883 }, points: [{ x: 20, y: 10 }, { x: 50, y: 20 }], review: 'accepted',
} as const)
const underlay: DrawingUnderlay = {
  id: asElementId('underlay'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
  source: replacement, referenceMeasurements: [row, { ...row, id: 'pending', label: 'Not reviewed', review: 'pending' }],
}
const originalFetch = globalThis.fetch
const objectUrl = jest.fn((blob: Blob) => `blob:page-${blob.size}`)
const revokeUrl = jest.fn()
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: objectUrl })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl })
beforeEach(() => {
  objectUrl.mockClear()
  revokeUrl.mockClear()
  globalThis.fetch = jest.fn(async (url: Parameters<typeof fetch>[0]) => ({
    ok: true,
    blob: async () => new Blob([String(url).includes('historical') ? 'old' : 'replacement'], { type: 'image/png' }),
  } as Response))
})
afterAll(() => { globalThis.fetch = originalFetch })

function info(source: ReferenceMeasurement['source']): UnderlayPageInfo {
  return {
    fileId: source.ref, name: source.name, page: source.page, pageCount: 4, format: 'pdf', width: pageSize.x, height: pageSize.y,
    sourceDigest: source.sourceDigest, lineworkUrl: null, imageUrl: `/${source.ref}.png`,
  }
}

function port(pageInfo: EditorUnderlaysPort['pageInfo']): EditorUnderlaysPort {
  return { pageInfo, candidates: async () => jsonAnswer({ files: [] }), linework: async () => jsonAnswer({ segments: [] }) }
}

it.each(['light', 'dark'] as const)('opens the saved revision even when a different underlay is placed in %s', async (colorScheme) => {
  const pageInfo = jest.fn(async ({ fileId, page }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) =>
    jsonAnswer(fileId === 'historical' && page === 2 ? info(pinnedSource) : info(replacement)))
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: port(pageInfo) })
  const submit = jest.fn(() => null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="citation-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={underlay} submit={submit} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>)
  expect(screen.getByTestId('citation-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  expect(screen.getAllByRole('button', { name: 'Open cited page' })).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  const preview = await screen.findByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })
  expect(screen.getByText('Approved plan.pdf · page 2')).toBeTruthy()
  expect(pageInfo.mock.calls.filter(([input]) => input.fileId === 'historical')).toEqual([
    [{ projectId: 'demo', fileId: 'historical', page: 2 }], [{ projectId: 'demo', fileId: 'historical', page: 2 }],
  ])
  expect(preview.querySelector('image')?.getAttribute('href')).toBe('blob:page-3')
  expect(preview.querySelector('polyline')?.getAttribute('points')).toBe('20,90 50,80')
  expect(screen.getByTestId('citation-focus-bounds')).toBeTruthy()
  expect(preview.getAttribute('viewBox')).not.toBe('0 0 120 100')
  fireEvent.click(screen.getByRole('button', { name: 'Show full page' }))
  expect(preview.getAttribute('viewBox')).toBe('0 0 120 100')
  expect(screen.queryByRole('region', { name: 'Placed PDF pin' })).toBeNull()
  const placedReads = pageInfo.mock.calls.filter(([input]) => input.fileId === 'replacement').length
  fireEvent.click(screen.getByRole('button', { name: 'Split with placed page' }))
  const placed = await screen.findByRole('img', { name: 'Verified placed PDF full page' })
  expect(pageInfo.mock.calls.filter(([input]) => input.fileId === 'replacement').slice(placedReads)).toEqual([
    [{ projectId: 'demo', fileId: 'replacement', page: 3 }], [{ projectId: 'demo', fileId: 'replacement', page: 3 }],
  ])
  expect(placed.getAttribute('viewBox')).toBe('0 0 120 100')
  expect(placed.querySelector('polyline, circle, [data-testid="citation-focus-bounds"]')).toBeNull()
  expect(preview.querySelector('polyline')?.getAttribute('points')).toBe('20,90 50,80')
  fireEvent.click(screen.getByRole('button', { name: 'Focus saved region' }))
  expect(preview.getAttribute('viewBox')).not.toBe('0 0 120 100')
  expect(placed.getAttribute('viewBox')).toBe('0 0 120 100')
  fireEvent.click(screen.getByRole('button', { name: 'Close split view' }))
  expect(screen.queryByRole('img', { name: 'Verified placed PDF full page' })).toBeNull()
  expect(screen.getByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })).toBe(preview)
  fireEvent.error(preview.querySelector('image')!)
  expect(screen.getByText('Cited source unavailable')).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Back to PDF measurements' }))
  await waitFor(() => expect(revokeUrl).toHaveBeenCalledWith('blob:page-3'))
  expect(screen.getByRole('button', { name: 'Open cited page' })).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
})

it('keeps the original source and highlight if the placed pin cannot be verified', async () => {
  const submit = jest.fn(() => null)
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: port(async ({ fileId }) =>
    jsonAnswer(fileId === 'historical' ? info(pinnedSource) : { ...info(replacement), sourceDigest: digest })) })
  render(<MutinyThemeProvider><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={underlay} submit={submit} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  const preview = await screen.findByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })
  fireEvent.click(screen.getByRole('button', { name: 'Split with placed page' }))
  expect(await screen.findByText('Placed source unavailable')).toBeTruthy()
  expect(screen.queryByRole('img', { name: 'Verified placed PDF full page' })).toBeNull()
  expect(preview.querySelector('polyline')?.getAttribute('points')).toBe('20,90 50,80')
  expect(within(screen.getByRole('region', { name: 'Placed PDF pin' })).getByText(/No other PDF revision was opened/)).toBeTruthy()
  expect(submit).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('opens a saved annotation locator without treating it as permission in %s', async (colorScheme) => {
  let denyHistorical = false
  const pageInfo = jest.fn(async ({ fileId }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) =>
    fileId === 'historical' && denyHistorical ? jsonAnswer({}, 403) : jsonAnswer(info(fileId === 'historical' ? pinnedSource : replacement)))
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: port(pageInfo) })
  const submit = jest.fn(() => null)
  const fixture = (placed: DrawingUnderlay) => <MutinyThemeProvider colorScheme={colorScheme} data-testid="locator-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={placed} submit={submit} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>
  const view = render(fixture(underlay))
  expect(screen.getByTestId('locator-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  const first = await screen.findByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })
  const crop = first.getAttribute('viewBox')
  fireEvent.click(screen.getByText('Show exact citation locator'))
  const locator = screen.getByLabelText<HTMLInputElement>('Exact citation locator').value
  expect(JSON.parse(locator)).toEqual(['mutiny.pdf-citation/1', 'demo', 'underlay', 'm1', 'local', 'historical', 2, digest,
    'length', [120, 100], [[20, 10], [50, 20]], row.quantity.value])
  fireEvent.click(screen.getByRole('button', { name: 'Back to PDF measurements' }))
  const enter = screen.getByText('Open an exact saved citation')
  fireEvent.click(enter)
  const input = screen.getByLabelText('Saved citation locator')
  const open = screen.getByRole('button', { name: 'Open saved citation locator' })
  const historicalReads = () => pageInfo.mock.calls.filter(([r]) => r.fileId === 'historical').length
  const before = historicalReads()
  fireEvent.change(input, { target: { value: locator.replace('historical', 'arbitrary') } })
  fireEvent.click(open)
  expect(screen.getByText(/No exact accepted citation is available/)).toBeTruthy()
  expect(historicalReads()).toBe(before)
  expect(pageInfo.mock.calls.some(([r]) => r.fileId === 'arbitrary')).toBe(false)
  fireEvent.change(input, { target: { value: locator } })
  fireEvent.click(open)
  const reopened = await screen.findByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })
  expect(reopened.getAttribute('viewBox')).toBe(crop)
  expect(reopened.querySelector('polyline')?.getAttribute('points')).toBe('20,90 50,80')
  view.rerender(fixture({ ...underlay, referenceMeasurements: [{ ...row, review: 'omitted' }] }))
  expect(screen.getByText(/This exact saved citation is no longer available/)).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  expect(revokeUrl).toHaveBeenCalledWith('blob:page-3')
  view.rerender(fixture(underlay))
  fireEvent.click(screen.getByRole('button', { name: 'Back to PDF measurements' }))
  denyHistorical = true
  fireEvent.click(screen.getByText('Open an exact saved citation'))
  fireEvent.change(screen.getByLabelText('Saved citation locator'), { target: { value: locator } })
  fireEvent.click(screen.getByRole('button', { name: 'Open saved citation locator' }))
  expect(await screen.findByText('Cited source unavailable')).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('keeps independent zoom, placed focus, and cited marks in %s', async (colorScheme) => {
  const third = { ...replacement, ref: 'third', name: 'Third plan.pdf', page: 4, sourceDigest: `sha256:${'c'.repeat(64)}` }
  const submit = jest.fn(() => null)
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: port(async ({ fileId }) =>
    jsonAnswer(info(fileId === 'historical' ? pinnedSource : fileId === 'third' ? third : replacement))) })
  const fixture = (placed: DrawingUnderlay) => <MutinyThemeProvider colorScheme={colorScheme} data-testid="split-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={placed} submit={submit} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>
  const view = render(fixture(underlay))
  expect(screen.getByTestId('split-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  const cited = await screen.findByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })
  fireEvent.click(screen.getByRole('button', { name: 'Show full page' }))
  fireEvent.change(screen.getByLabelText('Cited page zoom'), { target: { value: '2' } })
  expect(cited.getAttribute('viewBox')).toBe('30 25 60 50')
  fireEvent.click(screen.getByRole('button', { name: 'Show saved measurement marks' }))
  expect(screen.getByRole('button', { name: 'Show saved measurement marks' }).getAttribute('aria-pressed')).toBe('false')
  expect(screen.getByRole('img', { name: 'Verified cited PDF page with marks hidden' })).toBe(cited)
  expect(cited.querySelector('polyline')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Split with placed page' }))
  const placed = await screen.findByRole('img', { name: 'Verified placed PDF full page' })
  fireEvent.change(screen.getByLabelText('Placed page zoom'), { target: { value: '4' } })
  expect(placed.getAttribute('viewBox')).toBe('45 37.5 30 25')
  fireEvent.change(screen.getByLabelText('Placed focus X'), { target: { value: '140' } })
  fireEvent.change(screen.getByLabelText('Placed focus Y'), { target: { value: '80' } })
  const focus = screen.getByRole<HTMLButtonElement>('button', { name: 'Focus placed point' })
  expect(focus.disabled).toBe(true)
  fireEvent.change(screen.getByLabelText('Placed focus X'), { target: { value: '95' } })
  fireEvent.click(focus)
  expect(placed.getAttribute('viewBox')).toBe('80 7.5 30 25')
  expect(cited.getAttribute('viewBox')).toBe('30 25 60 50')

  fireEvent.click(screen.getByRole('button', { name: 'Close split view' }))
  fireEvent.click(screen.getByRole('button', { name: 'Split with placed page' }))
  const reopened = await screen.findByRole('img', { name: 'Verified placed PDF detail' })
  expect(reopened.getAttribute('viewBox')).toBe('80 7.5 30 25')
  expect(cited.querySelector('polyline')).toBeNull()
  view.rerender(fixture({ ...underlay, source: third }))
  expect(screen.getByRole('img', { name: 'Verified placed PDF detail' })).toBe(reopened)
  fireEvent.click(screen.getByRole('button', { name: 'Close split view' }))
  fireEvent.click(screen.getByRole('button', { name: 'Split with placed page' }))
  expect((await screen.findByRole('img', { name: 'Verified placed PDF full page' })).getAttribute('viewBox')).toBe('0 0 120 100')
  expect(cited.getAttribute('viewBox')).toBe('30 25 60 50')
  expect(cited.querySelector('polyline')).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it('holds the original split pin across an active placement change until the user reopens it', async () => {
  const third = { ...replacement, ref: 'third', name: 'Third plan.pdf', page: 4, sourceDigest: `sha256:${'c'.repeat(64)}` }
  const submit = jest.fn(() => null)
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: port(async ({ fileId }) =>
    jsonAnswer(info(fileId === 'historical' ? pinnedSource : fileId === 'third' ? third : replacement))) })
  const fixture = (placed: DrawingUnderlay) => <MutinyThemeProvider><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={placed} submit={submit} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>
  const snapshots = JSON.stringify([underlay.source, underlay.referenceMeasurements, third])
  const view = render(fixture(underlay))
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  const citation = await screen.findByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })
  fireEvent.click(screen.getByRole('button', { name: 'Split with placed page' }))
  const second = await screen.findByRole('img', { name: 'Verified placed PDF full page' })
  view.rerender(fixture({ ...underlay, source: third }))
  const pane = within(screen.getByRole('region', { name: 'Placed PDF pin' }))
  expect(pane.getByText(/Revised plan.pdf · page 3/)).toBeTruthy()
  expect(screen.getByText(/The placed pin changed/)).toBeTruthy()
  expect(pane.queryByText(/Third plan.pdf/)).toBeNull()
  expect(pane.getByRole('img')).toBe(second)
  fireEvent.click(screen.getByRole('button', { name: 'Close split view' }))
  fireEvent.click(screen.getByRole('button', { name: 'Split with placed page' }))
  expect(screen.getByText(/Third plan.pdf · page 4/)).toBeTruthy()
  expect(await screen.findByRole('img', { name: 'Verified placed PDF full page' })).not.toBe(second)
  expect(screen.getByRole('img', { name: 'Verified PDF page with the saved measurement highlighted' })).toBe(citation)
  expect(JSON.stringify([underlay.source, underlay.referenceMeasurements, third])).toBe(snapshots)
  expect(submit).not.toHaveBeenCalled()
})

it('does not open a split onto an unpinned page or duplicate the current citation', async () => {
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: port(async ({ fileId }) =>
    jsonAnswer(info(fileId === 'historical' ? pinnedSource : replacement))) })
  const submit = jest.fn(() => null)
  const fixture = (source: DrawingUnderlay['source']) => <MutinyThemeProvider><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={{ ...underlay, source }} submit={submit} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>
  const view = render(fixture({ ...replacement, sourceDigest: 'invalid' }))
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  expect(await screen.findByText(/no saved PDF pin to open in split view/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Split with placed page' })).toBeNull()
  view.rerender(fixture(pinnedSource))
  expect(screen.queryByText(/no saved PDF pin to open in split view/)).toBeNull()
  expect(screen.queryByRole('button', { name: 'Split with placed page' })).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it('explains unavailable exact evidence without substituting newer bytes', async () => {
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: port(async ({ fileId }) =>
    jsonAnswer(fileId === 'historical' ? { ...info(pinnedSource), sourceDigest: changed } : info(replacement))) })
  render(<MutinyThemeProvider><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={underlay} submit={jest.fn(() => null)} editBlocked="Read only" />
  </EditorHostProvider></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Open cited page' }))
  expect(await screen.findByText('Cited source unavailable')).toBeTruthy()
  expect(screen.getByText(/No other PDF revision was opened/)).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  expect(objectUrl.mock.calls.some(([blob]) => blob.size === 3)).toBe(false)
})

it('rejects the wrong page size, file, page or an access failure instead of falling back', async () => {
  for (const change of [{ width: 121 }, { height: 101 }, { fileId: 'alias' }, { page: 3 }]) {
    await expect(readReferenceCitation(port(async () => jsonAnswer({ ...info(pinnedSource), ...change })), 'demo', row, new AbortController().signal))
      .rejects.toThrow()
  }
  await expect(readReferenceCitation(port(async () => jsonAnswer({}, 403)), 'demo', row, new AbortController().signal)).rejects.toThrow(/can’t see this project/)
})

it('refuses a source whose host digest changes between obtaining metadata and verifying the loaded picture', async () => {
  const pageInfo = jest.fn()
    .mockResolvedValueOnce(jsonAnswer(info(pinnedSource)))
    .mockResolvedValueOnce(jsonAnswer({ ...info(pinnedSource), sourceDigest: changed }))
  await expect(readReferenceCitation(port(pageInfo), 'demo', row, new AbortController().signal)).rejects.toThrow(/changed while/)
  expect(pageInfo).toHaveBeenCalledTimes(2)
})

it('independently rejects wrong placed page dimensions or a pin change during the picture read', async () => {
  for (const revised of [{ width: 121 }, { sourceDigest: digest }, { fileId: 'alias' }, { page: 2 }]) {
    const pageInfo = jest.fn().mockResolvedValueOnce(jsonAnswer(info(replacement))).mockResolvedValueOnce(jsonAnswer({ ...info(replacement), ...revised }))
    await expect(readPlacedReferencePdf(port(pageInfo), 'demo', replacement, new AbortController().signal)).rejects.toThrow(/changed while/)
    expect(pageInfo).toHaveBeenCalledTimes(2)
  }
})

it('allows preview-pinned evidence only when the exact returned picture bytes match', async () => {
  const originalBlob = globalThis.Blob
  const subtle = Object.getOwnPropertyDescriptor(crypto, 'subtle')
  try {
    globalThis.Blob = NodeBlob as unknown as typeof Blob
    Object.defineProperty(crypto, 'subtle', { configurable: true, value: webcrypto.subtle })
    const observed = createHash('sha256').update('pdf-page:2:120:100\nold').digest('hex')
    const pinned = { ...row, source: { ...pinnedSource, sourceDigest: `preview-sha256:${observed}` } }
    const pageInfo = jest.fn(async () => jsonAnswer({ ...info(pinnedSource), sourceDigest: undefined }))
    await expect(readReferenceCitation(port(pageInfo), 'demo', pinned, new AbortController().signal)).resolves.toMatchObject({ size: 3 })
    expect(pageInfo).toHaveBeenCalledTimes(1)
    globalThis.fetch = jest.fn(async () => ({ ok: true, blob: async () => new Blob(['modified'], { type: 'image/png' }) }) as Response)
    await expect(readReferenceCitation(port(pageInfo), 'demo', pinned, new AbortController().signal)).rejects.toThrow(/not the page revision/)
  } finally {
    globalThis.Blob = originalBlob
    if (subtle) Object.defineProperty(crypto, 'subtle', subtle)
    else Reflect.deleteProperty(crypto, 'subtle')
  }
})
