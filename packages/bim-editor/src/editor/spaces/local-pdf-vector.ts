import type { Vec2 } from '@permitzip/bim-kernel'
import type { PDFPageProxy } from 'pdfjs-dist'
import { inspectVerifiedLocalPdf, openBrowserLocalPdf, type LocalPdfNotRead, type LocalPdfPin, type LocalPdfTask } from './verified-local-pdf'

// PDF.js does not publish the inner draw-op encoding. Fail closed if its exact
// version changes, and keep the real-document fixture alongside the adapter.
const PACKED_PATH_PDFJS_VERSION = '6.5.438'
const DRAW_MOVE_TO = 0
const DRAW_LINE_TO = 1
const MAX_DRAWING_OPERATORS = 128
export const MAX_LOCAL_VECTOR_POINTS = 16

type VectorPage = Pick<PDFPageProxy, 'view' | 'rotate' | 'userUnit' | 'getOperatorList'>
type DrawingOps = Pick<typeof import('pdfjs-dist').OPS, 'save' | 'restore' | 'setLineWidth' | 'setStrokeRGBColor' | 'constructPath' | 'stroke'>
interface LocalVectorPage {
  readonly page: VectorPage
  readonly version: string
  readonly ops: DrawingOps
  readonly disableAnnotations: number
}
type OpenVectorPdf = (bytes: Uint8Array<ArrayBuffer>) => Promise<LocalPdfTask<LocalVectorPage>>
export interface VectorTraceSuggestion {
  readonly coverage: 'suggestion'
  readonly pin: LocalPdfPin
  readonly pageSize: Vec2
  readonly points: readonly [Vec2, Vec2, ...Vec2[]]
}
type VectorDecline<C extends string> = { readonly coverage: C; readonly pin: LocalPdfPin; readonly reason: string }
type TraceRead = LocalPdfNotRead | VectorTraceSuggestion | VectorDecline<'no-suggestion' | 'ambiguous' | 'unsupported' | 'partial'>
type Stroke = { readonly points: VectorTraceSuggestion['points']; readonly width: number }
export type LocalVectorStrokes = { readonly coverage: 'strokes'; readonly pin: LocalPdfPin; readonly pageSize: Vec2; readonly strokes: readonly Stroke[] }

const openBrowserVectorPdf: OpenVectorPdf = async (bytes) => {
  const { pdfjs, task } = await openBrowserLocalPdf(bytes)
  return {
    destroy: () => task.destroy(),
    promise: task.promise.then((doc) => ({
      numPages: doc.numPages,
      getPage: async (page: number) => ({
        page: await doc.getPage(page), version: pdfjs.version, ops: pdfjs.OPS, disableAnnotations: pdfjs.AnnotationMode.DISABLE,
      }),
    })),
  }
}

const side = (a: Vec2, b: Vec2, p: Vec2) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)
const between = (a: Vec2, b: Vec2, p: Vec2) =>
  p.x >= Math.min(a.x, b.x) && p.x <= Math.max(a.x, b.x) && p.y >= Math.min(a.y, b.y) && p.y <= Math.max(a.y, b.y)

function simpleOpen(points: readonly Vec2[]): boolean {
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!, b = points[i]!, next = points[i + 1]
    if (next && side(a, b, next) === 0 && (between(a, b, next) || between(b, next, a))) return false
    for (let j = i + 2; j < points.length; j++) {
      const c = points[j - 1]!, d = points[j]!
      const ac = side(a, b, c), ad = side(a, b, d), ca = side(c, d, a), cb = side(c, d, b)
      if ((Math.sign(ac) * Math.sign(ad) < 0 && Math.sign(ca) * Math.sign(cb) < 0) ||
        (ac === 0 && between(a, b, c)) || (ad === 0 && between(a, b, d)) ||
        (ca === 0 && between(c, d, a)) || (cb === 0 && between(c, d, b))) return false
    }
  }
  return true
}

function openPolyline(args: unknown, stroke: number, pageSize: Vec2): VectorTraceSuggestion['points'] | 'too-many-points' | undefined {
  // v6.5.438 getOperatorList: [paintOp, [packedDrawOps], exactPathBounds].
  if (!Array.isArray(args) || args.length !== 3 || args[0] !== stroke || !Array.isArray(args[1]) || args[1].length !== 1) return
  const data = args[1][0], bounds = args[2]
  if (!(data instanceof Float32Array) || !(bounds instanceof Float32Array) || bounds.length !== 4 || data.length < 6 ||
    data.length % 3 !== 0 || data[0] !== DRAW_MOVE_TO) return
  if (data.length / 3 > MAX_LOCAL_VECTOR_POINTS) return 'too-many-points'
  const points: Vec2[] = []
  for (let at = 0; at < data.length; at += 3) {
    if (at && data[at] !== DRAW_LINE_TO) return
    const x = data[at + 1]!, y = data[at + 2]!
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > pageSize.x || y > pageSize.y) return
    points.push({ x, y })
  }
  if (new Set(points.map(({ x, y }) => `${x},${y}`)).size !== points.length || !simpleOpen(points)) return
  const xs = points.map(({ x }) => x), ys = points.map(({ y }) => y)
  const expected = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
  if (!bounds.every((v, i) => v === expected[i])) return
  return [points[0]!, points[1]!, ...points.slice(2)]
}

/** Ordinary open page-content strokes only. The caller must not infer shapes from unsupported operators. */
export function readLocalPdfStrokes(
  file: Pick<File, 'size' | 'arrayBuffer'>, pin: LocalPdfPin, signal: AbortSignal, open: OpenVectorPdf = openBrowserVectorPdf,
) {
  type StrokesRead = LocalVectorStrokes | VectorDecline<'unsupported' | 'partial'>
  return inspectVerifiedLocalPdf<LocalVectorPage, StrokesRead>(file, pin, signal, open, async ({ page, version, ops, disableAnnotations }, active) => {
    const report = (coverage: 'unsupported' | 'partial', reason: string): StrokesRead => ({ coverage, reason, pin })
    if (version !== PACKED_PATH_PDFJS_VERSION) return report('unsupported', 'This PDF reader version does not have a verified vector trace adapter.')
    const [left, bottom, width, height] = page.view
    if (page.view.length !== 4 || left !== 0 || bottom !== 0 || page.rotate !== 0 || page.userUnit !== 1 ||
        typeof width !== 'number' || typeof height !== 'number' || ![width, height].every((v) => Number.isFinite(v) && v > 0 && v <= 1e9))
      return report('unsupported', 'This page uses a rotation, crop origin or unit scale the trace cannot place.')
    const pageSize = { x: width, y: height }
    // getOperatorList's OPLIST intent preserves explicit transforms in v6.5.438.
    // Annotations are deliberately not page-content trace evidence.
    const { fnArray, argsArray } = await page.getOperatorList({ intent: 'display', annotationMode: disableAnnotations })
    active.throwIfAborted()
    if (fnArray.length !== argsArray.length) return report('unsupported', 'The drawing operators could not be matched reliably.')
    if (fnArray.length > MAX_DRAWING_OPERATORS) return report('partial', 'This page exceeds the simple-path checking limit. No candidate was selected.')
    const strokes: Stroke[] = []
    const savedWidths: number[] = []
    let strokeWidth = 1
    for (let i = 0; i < fnArray.length; i++) {
      const op = fnArray[i], args: unknown = argsArray[i]
      if (op === ops.save && args === null) { savedWidths.push(strokeWidth); continue }
      if (op === ops.restore && args === null && savedWidths.length > 0) { strokeWidth = savedWidths.pop()!; continue }
      if (op === ops.setLineWidth && Array.isArray(args) && args.length === 1 && Number.isFinite(args[0]) && args[0] >= 0) { strokeWidth = args[0]; continue }
      if (op === ops.setStrokeRGBColor && Array.isArray(args) && args.length === 1 && args[0] === '#000000') continue
      if (op !== ops.constructPath)
        return report('unsupported', 'This page contains text, images, transforms or other drawing instructions outside the simple trace check.')
      const candidate = openPolyline(args, ops.stroke, pageSize)
      if (candidate === 'too-many-points') return report('partial', 'A path exceeds the 16-point trace limit. No candidate was selected.')
      if (!candidate) return report('unsupported', 'A path is not a simple open chain of straight segments wholly on the page.')
      strokes.push({ points: candidate, width: strokeWidth })
    }
    if (savedWidths.length !== 0) return report('unsupported', 'The saved drawing state could not be checked.')
    return { coverage: 'strokes', pin, pageSize, strokes }
  })
}

/** One ordinary open page-content path. Not recognition of parts, symbols, outlines or fill. */
export async function readLocalPdfVector(
  file: Pick<File, 'size' | 'arrayBuffer'>, pin: LocalPdfPin, signal: AbortSignal, open: OpenVectorPdf = openBrowserVectorPdf,
): Promise<TraceRead> {
  const found = await readLocalPdfStrokes(file, pin, signal, open)
  if (found.coverage !== 'strokes') return found
  if (found.strokes.length > 1) return { coverage: 'ambiguous', pin, reason: 'More than one open path was painted. The check does not guess which to measure or join them.' }
  return found.strokes[0] ? { coverage: 'suggestion', pin, pageSize: found.pageSize, points: found.strokes[0].points }
    : { coverage: 'no-suggestion', pin, reason: 'No supported open path was found. Other shapes or symbols were not checked.' }
}
