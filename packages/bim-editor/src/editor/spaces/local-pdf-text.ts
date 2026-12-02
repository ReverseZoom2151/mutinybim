import type { Vec2 } from '@permitzip/bim-kernel'
import type { PDFPageProxy } from 'pdfjs-dist'
import { inspectVerifiedLocalPdf, localPdfNotRead, openBrowserLocalPdf, type LocalPdfPin, type LocalPdfTask } from './verified-local-pdf'

/** Search of local original bytes, one page. No host lookup or raster OCR. */
export type LocalPdfTextPin = LocalPdfPin
export { hasOriginalPdfPin } from './verified-local-pdf'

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

type TextPage = Pick<PDFPageProxy, 'getViewport' | 'streamTextContent'>
type OpenPdf = (bytes: Uint8Array<ArrayBuffer>) => Promise<LocalPdfTask<TextPage>>

const MAX_TEXT_ITEMS = 4096
const MAX_TEXT_CHARS = 120_000
export const MAX_PDF_TEXT_QUERY = 100
const MAX_HITS = 50
const openBrowserPdf: OpenPdf = async (bytes) => (await openBrowserLocalPdf(bytes)).task

function words(value: string): string {
  return value.normalize('NFC').replace(/\s+/gu, ' ').trim()
}

export function findLocalPdfText(result: Extract<LocalPdfText, { runs: readonly TextRun[] }>, query: string) {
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

export async function readLocalPdfText(file: Pick<File, 'size' | 'arrayBuffer'>, pin: LocalPdfTextPin, signal: AbortSignal, open: OpenPdf = openBrowserPdf): Promise<LocalPdfText> {
  return inspectVerifiedLocalPdf<TextPage, LocalPdfText>(file, pin, signal, open, async (page, active) => {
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
        if (!Array.isArray(part.value?.items)) return localPdfNotRead('Text runs could not be read from this PDF page.')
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
  })
}
