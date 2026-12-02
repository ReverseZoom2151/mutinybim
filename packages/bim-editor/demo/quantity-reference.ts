import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { jsonAnswer } from '@permitzip/bim-editor/host/local'

export const SAMPLE_REFERENCE_FILE = 'sample-quantity-plan'
export const SAMPLE_REFERENCE_ROOT = '/demo/quantity-reference'
export const SAMPLE_REFERENCE_WIDTH = 250
export const SAMPLE_REFERENCE_HEIGHT = 150

// A synthetic plan and enlarged detail, in PDF points from the lower left.
export const SAMPLE_REFERENCE_LINES = [
  [20, 20, 120, 20], [120, 20, 120, 80], [120, 80, 20, 80], [20, 80, 20, 20],
  [70, 20, 70, 70], [39, 39, 41, 41], [39, 41, 41, 39], [59, 39, 61, 41], [59, 41, 61, 39],
  [160, 40, 220, 40], [220, 40, 220, 70], [220, 70, 160, 70], [160, 70, 160, 40],
] as const
export const SAMPLE_REFERENCE_LABELS = [
  { x: 20, y: 90, text: 'Floor plan' },
  { x: 54, y: 10, text: '5,000 mm' },
  { x: 160, y: 80, text: 'Enlarged detail' },
  { x: 176, y: 30, text: '600 mm' },
] as const

export function createDemoReferenceUnderlays(): EditorUnderlaysPort {
  const project = 'showcase-demo'
  return {
    async candidates({ projectId }) {
      return jsonAnswer({ files: projectId === project ? [{
        fileId: SAMPLE_REFERENCE_FILE, name: 'Synthetic quantity plan.pdf', format: 'pdf',
        sizeBytes: null, updatedAt: '2026-01-01T00:00:00Z', unsupportedReason: null,
      }] : [] })
    },
    async pageInfo({ projectId, fileId, page }) {
      if (projectId !== project || fileId !== SAMPLE_REFERENCE_FILE || page !== 1) return new Response(JSON.stringify({ error: 'There is no such demo PDF page.' }), { status: 404 })
      return fetch(`${SAMPLE_REFERENCE_ROOT}/page.json`, { cache: 'no-store' })
    },
    async linework({ url }) {
      return url === `${SAMPLE_REFERENCE_ROOT}/linework.json` ? jsonAnswer({ segments: SAMPLE_REFERENCE_LINES }) : new Response(null, { status: 404 })
    },
  }
}
