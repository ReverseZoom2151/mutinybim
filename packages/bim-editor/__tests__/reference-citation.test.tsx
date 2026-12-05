/** @jest-environment jsdom */
import { Blob as NodeBlob } from 'node:buffer'
import { createHash, webcrypto } from 'node:crypto'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import type { UnderlayPageInfo } from '../src/contracts/bim/underlays/formats'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readReferenceCitation } from '../src/editor/spaces/reference-citation'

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

function info(source: typeof pinnedSource | typeof replacement): UnderlayPageInfo {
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
  fireEvent.error(preview.querySelector('image')!)
  expect(screen.getByText('Cited source unavailable')).toBeTruthy()
  expect(screen.queryByRole('img')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Back to PDF measurements' }))
  await waitFor(() => expect(revokeUrl).toHaveBeenCalledWith('blob:page-3'))
  expect(screen.getByRole('button', { name: 'Open cited page' })).toBeTruthy()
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
