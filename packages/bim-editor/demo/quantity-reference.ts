import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { jsonAnswer } from '@permitzip/bim-editor/host/local'

export const SAMPLE_REFERENCE_FILE = 'sample-quantity-plan'
export const SAMPLE_REFERENCE_ROOT = '/demo/quantity-reference'
export const SAMPLE_REFERENCE_WIDTH = 250
export const SAMPLE_REFERENCE_HEIGHT = 150
export const SAMPLE_VECTOR_FILE = 'sample-open-vector-trace'
export const SAMPLE_VECTOR_ROOT = '/demo/quantity-vector'
export const SAMPLE_VECTOR_NAME = 'Synthetic open vector trace.pdf'
// Two ordinary stroke pages. The second deliberately offers no unique trace.
export const SAMPLE_VECTOR_PAGES = [
  [[[20, 20], [60, 20], [60, 60], [100, 80]]],
  [[[20, 20], [80, 40]], [[40, 60], [110, 90]]],
] as const
export const SAMPLE_MARKS_FILE = 'sample-vector-exemplar'
export const SAMPLE_MARKS_ROOT = '/demo/quantity-marks'
export const SAMPLE_MARKS_NAME = 'Synthetic vector exemplar.pdf'
const leftMark = [[20, 20], [35, 20], [35, 35]] as const
const rightMark = [[80, 45], [95, 45], [95, 60]] as const
const SAMPLE_MARKS_PAGES = [
  [leftMark, rightMark, [[160, 30], [180, 48]]],
  [leftMark, rightMark, [[150, 20], [150, 35], [165, 35]]],
] as const
export type DemoVectorPage = readonly (readonly [readonly [number, number], ...ReadonlyArray<readonly [number, number]>])[]
export const SAMPLE_VECTOR_DRAWINGS: readonly { readonly fileId: string; readonly name: string; readonly root: string; readonly pages: readonly DemoVectorPage[] }[] = [
  { fileId: SAMPLE_VECTOR_FILE, name: SAMPLE_VECTOR_NAME, root: SAMPLE_VECTOR_ROOT, pages: SAMPLE_VECTOR_PAGES },
  { fileId: SAMPLE_MARKS_FILE, name: SAMPLE_MARKS_NAME, root: SAMPLE_MARKS_ROOT, pages: SAMPLE_MARKS_PAGES },
]

// A synthetic floor plan, in PDF points from the lower left. Used to produce both PDF and preview.
export const SAMPLE_REFERENCE_LINES = [
  [20, 20, 120, 20], [120, 20, 120, 80], [120, 80, 20, 80], [20, 80, 20, 20],
  [70, 20, 70, 70], [39, 39, 41, 41], [39, 41, 41, 39], [59, 39, 61, 41], [59, 41, 61, 39],
] as const

export function createDemoReferenceUnderlays(): EditorUnderlaysPort {
  const project = 'showcase-demo'
  return {
    async candidates({ projectId }) {
      return jsonAnswer({ files: projectId === project ? [{
        fileId: SAMPLE_REFERENCE_FILE, name: 'Synthetic quantity plan.pdf', format: 'pdf',
        sizeBytes: null, updatedAt: '2026-01-01T00:00:00Z', unsupportedReason: null,
      }, ...SAMPLE_VECTOR_DRAWINGS.map(({ fileId, name }) => ({
        fileId, name, format: 'pdf',
        sizeBytes: null, updatedAt: '2026-01-01T00:00:00Z', unsupportedReason: null,
      }))] : [] })
    },
    async pageInfo({ projectId, fileId, page }) {
      if (projectId === project && fileId === SAMPLE_REFERENCE_FILE && page === 1) return fetch(`${SAMPLE_REFERENCE_ROOT}/page.json`, { cache: 'no-store' })
      const drawing = SAMPLE_VECTOR_DRAWINGS.find((sample) => sample.fileId === fileId)
      if (projectId === project && drawing && Number.isInteger(page) && page >= 1 && page <= drawing.pages.length) {
        return fetch(`${drawing.root}/${page}/page.json`, { cache: 'no-store' })
      }
      return new Response(JSON.stringify({ error: 'There is no such demo PDF page.' }), { status: 404 })
    },
    async linework({ url }) {
      return url === `${SAMPLE_REFERENCE_ROOT}/linework.json` ? jsonAnswer({ segments: SAMPLE_REFERENCE_LINES }) : new Response(null, { status: 404 })
    },
  }
}
