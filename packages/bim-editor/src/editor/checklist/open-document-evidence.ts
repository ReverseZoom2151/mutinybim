// SPDX-License-Identifier: Apache-2.0
import { resolveDocumentEvidence, verifyDocumentEvidenceBytes, type DocumentEvidenceAnchor } from '@permitzip/bim-kernel'
import { evidenceAddress, evidenceAddresses, readEvidenceWorkbook, type OpenEvidenceCell } from './evidence-xlsx'

export type OpenDocumentEvidence =
  | { readonly kind: 'picture'; readonly url: string; readonly width: number; readonly height: number }
  | { readonly kind: 'cells'; readonly source: 'XLSX' | 'CSV'; readonly selected: readonly OpenEvidenceCell[] }

const cap = 32 * 1024 * 1024
const whole = { left: 0, top: 0, right: 1, bottom: 1 }
type Region = typeof whole

function frame(w: number, h: number, region: Region) {
  const width = w * (region.right - region.left), height = h * (region.bottom - region.top)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || w > 100_000 || h > 100_000) {
    throw Error('The evidence region cannot be displayed.')
  }
  const scale = Math.min(960 / width, 640 / height, 4)
  if (width * scale < 1 || height * scale < 1) throw Error('The evidence region is too small to display safely.')
  const canvas = document.createElement('canvas')
  canvas.width = Math.floor(width * scale)
  canvas.height = Math.floor(height * scale)
  const context = canvas.getContext('2d')
  if (!context) throw Error('This browser cannot draw the evidence image.')
  return { canvas, context, scale }
}

function picture(canvas: HTMLCanvasElement): OpenDocumentEvidence {
  return { kind: 'picture', url: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height }
}

async function openPdf(anchor: DocumentEvidenceAnchor, bytes: Uint8Array) {
  const location = anchor.locator
  if (location.kind !== 'pdf_page') throw Error('This is not a PDF page locator.')
  const { PDF_WORKER_SRC } = await import('@permitzip/bim-editor/assets/pdf-worker')
  const { pdfjs } = await import('react-pdf')
  pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC
  // The worker may transfer its input. Keep the original in this local review for the pin check.
  const task = pdfjs.getDocument({ data: bytes.slice(), stopAtErrors: true })
  const timeout = setTimeout(() => { void task.destroy().catch(() => undefined) }, 15_000)
  try {
    const pdf = await task.promise
    resolveDocumentEvidence(anchor, { assetRef: anchor.assetRef, bytes, kind: 'pdf', pages: pdf.numPages })
    const page = await pdf.getPage(location.page), base = page.getViewport({ scale: 1 }), region = location.region ?? whole
    const { canvas, context, scale } = frame(base.width, base.height, region)
    const viewport = page.getViewport({ scale, offsetX: -region.left * base.width * scale, offsetY: -region.top * base.height * scale })
    // Only the cited area is drawn to the returned canvas. No PDF annotation, link, full page or extracted text is released.
    await page.render({ canvas, canvasContext: context, viewport, intent: 'print', annotationMode: pdfjs.AnnotationMode.DISABLE }).promise
    return picture(canvas)
  } finally { clearTimeout(timeout); await task.destroy() }
}

async function openImage(anchor: DocumentEvidenceAnchor, bytes: Uint8Array) {
  if (anchor.locator.kind !== 'image_region') throw Error('This is not an image region locator.')
  const kind = [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v) ? 'image/png' :
    bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? 'image/jpeg' : null
  if (!kind) throw Error('Choose a supported PNG or JPEG with the exact source bytes.')
  resolveDocumentEvidence(anchor, { assetRef: anchor.assetRef, bytes, kind: 'image' })
  const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: kind }))
  try {
    const r = anchor.locator.region
    const { canvas, context } = frame(bitmap.width, bitmap.height, r)
    context.drawImage(bitmap, r.left * bitmap.width, r.top * bitmap.height, (r.right - r.left) * bitmap.width,
      (r.bottom - r.top) * bitmap.height, 0, 0, canvas.width, canvas.height)
    return picture(canvas)
  } finally { bitmap.close() }
}

/** UTF-8 CSV is one logical sheet. Quoted newlines and escaped quotes are cells, not new rows. */
export function readEvidenceCsv(bytes: Uint8Array, range: string) {
  if (bytes.length > 1024 * 1024) throw Error('This CSV is above the 1 MB preview limit.')
  const source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  const box = evidenceAddresses(range)
  const saved = new Map<string, string>()
  let row = 1, column = 1, columns = 0, value = '', quote = false, closed = false, seen = false
  const push = () => {
    if (row > 20_000 || column > 16_384 || value.length > 2000) throw Error('A CSV field exceeds the preview limits.')
    columns = Math.max(columns, column)
    if (row >= box.start.row && row <= box.end.row && column >= box.start.column && column <= box.end.column) {
      saved.set(evidenceAddress(row, column), value)
    }
    value = ''; closed = false
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i]!
    if (quote) {
      if (c === '"' && source[i + 1] === '"') { value += '"'; i++ }
      else if (c === '"') { quote = false; closed = true }
      else value += c
    } else if (c === ',' || c === '\r' || c === '\n') {
      push()
      if (c === ',') { column++; seen = true }
      else { if (c === '\r' && source[i + 1] === '\n') i++; row++; column = 1; seen = false }
    } else {
      if (closed || c === '\0') throw Error('A CSV field is unreadable.')
      if (c === '"') { if (value) throw Error('A CSV quote is unreadable.'); quote = true }
      else value += c
      seen = true
    }
  }
  if (quote) throw Error('A CSV field is missing its closing quote.')
  if (seen) push()
  const selected: OpenEvidenceCell[] = []
  for (let r = box.start.row; r <= box.end.row; r++) for (let c = box.start.column; c <= box.end.column; c++) {
    const address = evidenceAddress(r, c)
    selected.push({ address, text: saved.get(address) ?? '' })
  }
  return { rows: seen ? row : row - 1, columns, selected }
}

/** Only explicit local bytes. Unsupported input is an unreadable anchor, never an inferred replacement. */
export async function openDocumentEvidence(anchor: DocumentEvidenceAnchor, file: Pick<File, 'size' | 'name' | 'arrayBuffer'>): Promise<OpenDocumentEvidence> {
  if (file.size < 1 || file.size > cap) throw Error('Choose the exact local file, up to 32 MB.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  verifyDocumentEvidenceBytes(anchor, { assetRef: anchor.assetRef, bytes })
  switch (anchor.locator.kind) {
    case 'pdf_page': return openPdf(anchor, bytes)
    case 'image_region': return openImage(anchor, bytes)
    case 'worksheet_cells': {
      const { sheet, range } = anchor.locator
      const xlsx = bytes[0] === 0x50 && bytes[1] === 0x4b
      if (!xlsx && !file.name.toLowerCase().endsWith('.csv')) throw Error('Choose the exact XLSX workbook or a UTF-8 CSV sheet.')
      const cells = xlsx ? await readEvidenceWorkbook(bytes, sheet, range) : readEvidenceCsv(bytes, range)
      resolveDocumentEvidence(anchor, { assetRef: anchor.assetRef, bytes, kind: 'worksheet', sheets: [{ name: sheet, rows: cells.rows, columns: cells.columns }] })
      return { kind: 'cells', source: xlsx ? 'XLSX' : 'CSV', selected: cells.selected }
    }
  }
}
