import type { Vec2 } from '@permitzip/bim-kernel'
import type { PDFDocumentLoadingTask, PDFPageProxy } from 'pdfjs-dist'

/** Search of local original bytes, requested pages only. No host lookup or raster OCR. */
export interface LocalPdfTextPin {
  readonly ref: string
  readonly name: string
  readonly page: number
  readonly digest: string
}

interface TextRun {
  readonly text: string
  /** Baseline origin of the whole PDF.js text run, not the bounds of the query. */
  readonly anchor?: Vec2
}

export type LocalPdfText =
  | { readonly coverage: 'not-read'; readonly reason: string }
  | {
    readonly coverage: 'read' | 'no-embedded-text' | 'partial'
    readonly pin: LocalPdfTextPin
    readonly pageSize?: Vec2
    readonly runs: readonly TextRun[]
  }

type ReadPage = Extract<LocalPdfText, { runs: readonly TextRun[] }>
export type LocalPdfTextPage = LocalPdfText & { readonly pin: LocalPdfTextPin }
type LocalPdfFile = Pick<File, 'size' | 'arrayBuffer'>

type PdfTask = Pick<PDFDocumentLoadingTask, 'destroy'> & {
  readonly promise: Promise<{
    readonly numPages: number
    getPage(page: number): Promise<Pick<PDFPageProxy, 'getViewport' | 'streamTextContent'>>
  }>
}
type OpenPdf = (bytes: Uint8Array<ArrayBuffer>) => Promise<PdfTask>

const MAX_FILE_BYTES = 16 * 1024 * 1024
export const MAX_LOCAL_PDF_TEXT_PAGES = 12
const MAX_TEXT_ITEMS = 4096
const MAX_TEXT_CHARS = 120_000
export const MAX_PDF_TEXT_QUERY = 100
const MAX_HITS = 50
const READ_TIMEOUT_MS = 15_000
const ORIGINAL_DIGEST = /^sha256:[a-f0-9]{64}$/

export function hasOriginalPdfPin(pin: LocalPdfTextPin): boolean {
  return ORIGINAL_DIGEST.test(pin.digest) && Number.isInteger(pin.page) && pin.page > 0
}

async function openBrowserPdf(bytes: Uint8Array<ArrayBuffer>): Promise<PdfTask> {
  const { PDF_WORKER_SRC, PDF_DOCUMENT_OPTIONS } = await import('@permitzip/bim-editor/assets/pdf-worker')
  const { pdfjs } = await import('react-pdf')
  pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC
  // The only resources loaded are the app's existing worker/font assets. No
  // document URL, scripts, links, or remote text-extraction service.
  return pdfjs.getDocument({
    data: bytes, ...PDF_DOCUMENT_OPTIONS, disableFontFace: true, useSystemFonts: false, stopAtErrors: true, enableXfa: false,
  })
}

function words(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim()
}

export function findLocalPdfText(result: ReadPage, query: string) {
  const needle = words(query.slice(0, MAX_PDF_TEXT_QUERY)).toLowerCase()
  const hits: TextRun[] = []
  let matches = 0
  if (needle) {
    for (const run of result.runs) {
      if (!run.text.toLowerCase().includes(needle)) continue
      matches++
      if (hits.length < MAX_HITS) hits.push(run)
    }
  }
  return { hits, matches }
}

async function extractPageText(page: Pick<PDFPageProxy, 'getViewport' | 'streamTextContent'>, pin: LocalPdfTextPin, active: AbortSignal): Promise<LocalPdfTextPage> {
  const viewport = page.getViewport({ scale: 1 })
  const pageSize = [viewport.width, viewport.height].every((v) => Number.isFinite(v) && v > 0) ? { x: viewport.width, y: viewport.height } : undefined
  const reader = page.streamTextContent().getReader()
  const runs: TextRun[] = []
  let items = 0, characters = 0, limited = false
  try {
    scan: for (;;) {
      const part = await reader.read()
      active.throwIfAborted()
      if (part.done) break
      if (!Array.isArray(part.value?.items)) return { coverage: 'not-read', pin, reason: 'Text runs could not be read from this PDF page.' }
      for (const item of part.value.items as unknown[]) {
        if (typeof item !== 'object' || item === null || !('str' in item) || typeof item.str !== 'string') continue
        items++
        characters += item.str.length
        if (items > MAX_TEXT_ITEMS || characters > MAX_TEXT_CHARS) { limited = true; break scan }
        const text = words(item.str)
        if (!text) continue
        let anchor: Vec2 | undefined
        const matrix = 'transform' in item ? item.transform : undefined
        if (pageSize && Array.isArray(matrix) && matrix.length === 6 && matrix.every((v: unknown) => typeof v === 'number' && Number.isFinite(v))) {
          const [x, down] = viewport.convertToViewportPoint(matrix[4] as number, matrix[5] as number)
          if (x !== undefined && down !== undefined) {
            const y = pageSize.y - down
            if (Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && x <= pageSize.x && y <= pageSize.y) anchor = { x, y }
          }
        }
        runs.push({ text, ...(anchor ? { anchor } : {}) })
      }
    }
  } finally {
    if (limited) void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
  return { coverage: limited ? 'partial' : runs.length ? 'read' : 'no-embedded-text', pin, pageSize, runs }
}

export async function readLocalPdfTextPages(file: LocalPdfFile, pin: LocalPdfTextPin, pageNumbers: readonly number[], signal: AbortSignal, open: OpenPdf = openBrowserPdf): Promise<readonly LocalPdfTextPage[]> {
  const pages = Array.from(new Set(pageNumbers.slice(0, MAX_LOCAL_PDF_TEXT_PAGES + 1)))
  const notRead = (reason: string): readonly LocalPdfTextPage[] => pages.map((page) => ({ coverage: 'not-read', pin: { ...pin, page }, reason }))
  if (!pages.length || pageNumbers.length > MAX_LOCAL_PDF_TEXT_PAGES || pages.some((page) => !Number.isSafeInteger(page) || page < 1)) {
    return [{ coverage: 'not-read', pin, reason: 'Choose between 1 and 12 distinct or repeated positive page numbers.' }]
  }
  if (!hasOriginalPdfPin(pin)) return notRead('This page has no pinned original PDF hash. A picture of the page cannot verify a PDF text read.')
  if (!Number.isInteger(file.size) || file.size < 1 || file.size > MAX_FILE_BYTES) return notRead('Choose a local PDF no larger than 16 MiB.')
  const deadline = AbortSignal.timeout(READ_TIMEOUT_MS)
  const active = AbortSignal.any([signal, deadline])
  let task: PdfTask | undefined
  let destroying: Promise<void> | undefined
  const stop = () => {
    if (task) destroying ??= task.destroy().catch(() => undefined)
    return destroying
  }
  const abort = () => { void stop() }
  try {
    active.throwIfAborted()
    const bytes = await file.arrayBuffer()
    active.throwIfAborted()
    if (bytes.byteLength !== file.size || !globalThis.crypto?.subtle) return notRead('The selected PDF bytes could not be verified in this browser.')
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    active.throwIfAborted()
    const digest = 'sha256:' + Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
    if (digest !== pin.digest) return notRead('The selected PDF is not the pinned source revision. No text was read.')
    task = await open(new Uint8Array(bytes))
    active.addEventListener('abort', abort, { once: true })
    if (active.aborted) abort()
    const doc = await task.promise
    active.throwIfAborted()
    const results: LocalPdfTextPage[] = []
    for (const number of pages) {
      const pagePin = { ...pin, page: number }
      if (number > doc.numPages) {
        results.push({ coverage: 'not-read', pin: pagePin, reason: 'The PDF does not contain the pinned page number.' })
        continue
      }
      try {
        const page = await doc.getPage(number)
        active.throwIfAborted()
        results.push(await extractPageText(page, pagePin, active))
      } catch {
        active.throwIfAborted()
        results.push({ coverage: 'not-read', pin: pagePin, reason: 'The selected PDF page could not be read.' })
      }
    }
    return results
  } catch (error) {
    signal.throwIfAborted()
    if (deadline.aborted) return notRead('The PDF took too long to read. The requested pages were not searched.')
    if (error instanceof Error && error.name === 'PasswordException') return notRead('This PDF requires a password. Its text was not read.')
    return notRead('The selected PDF page could not be read.')
  } finally {
    active.removeEventListener('abort', abort)
    await stop()
  }
}

/** Search only the explicitly selected pages. Hits always carry their own exact source citation. */
export function findLocalPdfTextPages(pages: readonly LocalPdfTextPage[], query: string) {
  const hits: { readonly pin: LocalPdfTextPin; readonly pageSize?: Vec2; readonly run: TextRun }[] = []
  let matches = 0
  for (const page of pages) {
    if (page.coverage === 'not-read') continue
    const found = findLocalPdfText(page, query)
    matches += found.matches
    for (const run of found.hits.slice(0, MAX_HITS - hits.length)) hits.push({ pin: page.pin, pageSize: page.pageSize, run })
  }
  return { hits, matches, incomplete: pages.some((page) => page.coverage !== 'read') }
}

/** Existing one-page API keeps the previous result shape. */
export async function readLocalPdfText(file: LocalPdfFile, pin: LocalPdfTextPin, signal: AbortSignal, open?: OpenPdf): Promise<LocalPdfText> {
  const [page] = await readLocalPdfTextPages(file, pin, [pin.page], signal, open)
  if (!page) return { coverage: 'not-read', reason: 'The selected PDF page could not be read.' }
  return page.coverage === 'not-read' ? { coverage: 'not-read', reason: page.reason } : page
}
