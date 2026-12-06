import { createHash } from 'node:crypto'
import type { PDFPageProxy } from 'pdfjs-dist'
import { findLocalPdfText, findLocalPdfTextPages, readLocalPdfText, readLocalPdfTextPages, type LocalPdfTextPin } from '../src/editor/spaces/local-pdf-text'

const bytes = new TextEncoder().encode('synthetic pinned original bytes')
const file = { size: bytes.byteLength, arrayBuffer: async () => bytes.slice().buffer }
const pin: LocalPdfTextPin = { ref: 'reviewed', name: 'Coordination plan.pdf', page: 2, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
const signal = () => new AbortController().signal
const text = (str: string, x: number, y: number) => ({ str, transform: [10, 0, 0, 10, x, y] })

function document(items: readonly unknown[], numPages = 2) {
  const task = { destroy: jest.fn(async () => undefined), getPage: jest.fn(async (_page: number) => ({
    getViewport: () => ({ width: 120, height: 100, convertToViewportPoint: (x: number, y: number) => [120 - y, 100 - x] }),
    streamTextContent: () => new ReadableStream({ start(controller) { controller.enqueue({ items }); controller.close() } }),
  }) as Pick<PDFPageProxy, 'getViewport' | 'streamTextContent'>) }
  const open = jest.fn(async () => ({ promise: Promise.resolve({ numPages, getPage: task.getPage }), destroy: task.destroy }))
  return { ...task, open }
}

it('verifies byte identity before parsing, reads only the pinned page and reports the run origin in viewport PDF points', async () => {
  const parser = document([text('CAFÉ  panel C-12', 21, 34), text('Panel C-2', 34, 41), text('Panel C-12 detail', 12, 150), { type: 'endMarkedContent' }])
  const read = await readLocalPdfText(file, pin, signal(), parser.open)
  expect(parser.getPage.mock.calls).toEqual([[2]])
  expect(parser.destroy).toHaveBeenCalledTimes(1)
  expect(read).toMatchObject({ coverage: 'read', pin, pageSize: { x: 120, y: 100 } })
  if (read.coverage === 'not-read') throw new Error(read.reason)
  expect(findLocalPdfText(read, 'cafe\u0301 panel  c-12')).toEqual({ matches: 1, hits: [{ text: 'CAFÉ panel C-12', anchor: { x: 86, y: 21 } }] })
  expect(findLocalPdfText(read, 'PANEL C-12')).toEqual({ matches: 2, hits: [
    { text: 'CAFÉ panel C-12', anchor: { x: 86, y: 21 } }, { text: 'Panel C-12 detail' },
  ] })
  expect(findLocalPdfText(read, 'panel .*')).toEqual({ matches: 0, hits: [] })
  expect(findLocalPdfText(read, 'panel c-2 panel')).toEqual({ matches: 0, hits: [] })
})

it('never opens different bytes, a preview pin, missing verified original or an oversized local file', async () => {
  const { open } = document([])
  for (const digest of [`sha256:${'0'.repeat(64)}`, `preview-${pin.digest}`, '']) {
    expect(await readLocalPdfText(file, { ...pin, digest }, signal(), open)).toMatchObject({ coverage: 'not-read' })
  }
  const arrayBuffer = jest.fn(file.arrayBuffer)
  expect(await readLocalPdfText({ size: 20 * 1024 * 1024, arrayBuffer }, pin, signal(), open)).toMatchObject({ coverage: 'not-read' })
  expect(arrayBuffer).not.toHaveBeenCalled()
  expect(open).not.toHaveBeenCalled()
})

it('distinguishes no readable embedded text from an unreadable or inaccessible page', async () => {
  const empty = document([text('    ', 0, 0)])
  expect(await readLocalPdfText(file, pin, signal(), empty.open)).toMatchObject({ coverage: 'no-embedded-text', runs: [] })
  const absent = document([], 1)
  expect(await readLocalPdfText(file, pin, signal(), absent.open)).toMatchObject({ coverage: 'not-read', reason: expect.stringMatching(/does not contain/) })
  expect(absent.getPage).not.toHaveBeenCalled()
  const passwordError = Object.assign(new Error('raw parser text should not be surfaced'), { name: 'PasswordException' })
  const destroy = jest.fn(async () => undefined)
  expect(await readLocalPdfText(file, pin, signal(), async () => ({ promise: Promise.reject(passwordError), destroy })))
    .toMatchObject({ coverage: 'not-read', reason: expect.stringMatching(/requires a password/) })
  expect(destroy).toHaveBeenCalledTimes(1)
})

it('caps an extracted page and returned matches without calling an incomplete read complete', async () => {
  const parser = document(Array.from({ length: 4200 }, (_, i) => text(`Panel ${i}`, 10, 10)))
  const read = await readLocalPdfText(file, pin, signal(), parser.open)
  expect(read.coverage).toBe('partial')
  if (read.coverage === 'not-read') throw new Error(read.reason)
  const matches = findLocalPdfText(read, 'panel')
  expect(matches.matches).toBe(4096)
  expect(matches.hits).toHaveLength(50)
  expect(matches.hits.at(-1)?.text).toBe('Panel 49')
  expect(parser.destroy).toHaveBeenCalledTimes(1)
})

it('verifies once and indexes only selected distinct pages with their own exact citations and coverage', async () => {
  const parser = document([])
  parser.getPage.mockImplementation(async (page) => {
    if (page === 2) throw new Error('an unreadable content stream')
    const items = page === 3 ? [text('Window W-13', 44, 60)] : []
    return (await document(items).getPage(page))
  })
  const open = jest.fn(async () => ({ ...await parser.open(), promise: Promise.resolve({ numPages: 5, getPage: parser.getPage }) }))
  const arrayBuffer = jest.fn(file.arrayBuffer)
  const pages = await readLocalPdfTextPages({ ...file, arrayBuffer }, pin, [3, 2, 3, 1, 10], signal(), open)
  expect(open).toHaveBeenCalledTimes(1)
  expect(arrayBuffer).toHaveBeenCalledTimes(1)
  expect(parser.getPage.mock.calls).toEqual([[3], [2], [1]])
  expect(parser.destroy).toHaveBeenCalledTimes(1)
  expect(pages.map((page) => [page.pin.page, page.coverage])).toEqual([[3, 'read'], [2, 'not-read'], [1, 'no-embedded-text'], [10, 'not-read']])
  expect(findLocalPdfTextPages(pages, 'window')).toMatchObject({
    incomplete: true, matches: 1, hits: [{ pin: { ...pin, page: 3 }, run: { text: 'Window W-13' } }],
  })
  expect(findLocalPdfTextPages(pages, 'missing')).toEqual({ incomplete: true, matches: 0, hits: [] })
})

it('does not open stale bytes or silently truncate an excessive requested page list', async () => {
  const { open } = document([])
  const arrayBuffer = jest.fn(file.arrayBuffer)
  const requested = Array.from({ length: 13 }, (_, i) => i + 1)
  const guardedFile = { ...file, arrayBuffer }
  expect(await readLocalPdfTextPages(guardedFile, pin, requested, signal(), open)).toMatchObject([{ coverage: 'not-read' }])
  expect(arrayBuffer).not.toHaveBeenCalled()
  const wrongDigest = { ...pin, digest: `sha256:${'0'.repeat(64)}` }
  expect(await readLocalPdfTextPages(guardedFile, wrongDigest, [1, 2], signal(), open)).toMatchObject([
    { coverage: 'not-read', pin: { ...wrongDigest, page: 1 } }, { coverage: 'not-read', pin: wrongDigest },
  ])
  expect(open).not.toHaveBeenCalled()
})
