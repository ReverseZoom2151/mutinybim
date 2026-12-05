import { createHash } from 'node:crypto'
import { readLocalPdfVector } from '../src/editor/spaces/local-pdf-vector'
import { localVectorPagesPdf } from './fixtures/local-vector-pages'

const bytes = localVectorPagesPdf()
const file = { size: bytes.byteLength, arrayBuffer: async () => bytes.slice().buffer }
const pin = { ref: 'reviewed', name: 'Fitted outline.pdf', page: 2, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` }
const signal = () => new AbortController().signal
const ops = { save: 10, restore: 11, setLineWidth: 2, setStrokeRGBColor: 58, constructPath: 91, stroke: 20 }
const path = [ops.stroke, [new Float32Array([0, 20, 30, 1, 60, 50])], new Float32Array([20, 30, 60, 50])]

function document(fnArray: number[], argsArray: unknown[], change: { rotate?: number; userUnit?: number; view?: number[]; version?: string } = {}) {
  const getOperatorList = jest.fn(async (_options?: unknown) => ({ fnArray, argsArray, lastChunk: true }))
  const destroy = jest.fn(async () => undefined)
  const getPage = jest.fn(async (_page: number) => ({
    page: { rotate: 0, userUnit: 1, view: [0, 0, 120, 100], ...change, getOperatorList },
    ops, version: change.version ?? '6.5.438', disableAnnotations: 0,
  }))
  const open = jest.fn(async () => ({ destroy, promise: Promise.resolve({ numPages: 15, getPage }) }))
  return { open, getPage, getOperatorList, destroy }
}

it('returns two exact page-space endpoints from one real-format stroke and only the pinned page', async () => {
  const parser = document([ops.save, ops.setLineWidth, ops.setStrokeRGBColor, ops.constructPath, ops.restore], [null, [2], ['#000000'], path, null])
  expect(await readLocalPdfVector(file, pin, signal(), parser.open)).toEqual({
    coverage: 'suggestion', pin, pageSize: { x: 120, y: 100 }, points: [{ x: 20, y: 30 }, { x: 60, y: 50 }],
  })
  expect(parser.getPage.mock.calls).toEqual([[2]])
  expect(parser.getOperatorList).toHaveBeenCalledWith({ intent: 'display', annotationMode: 0 })
  expect(parser.destroy).toHaveBeenCalledTimes(1)
})

it('does not open a different original, preview-only pin or oversized file', async () => {
  const parser = document([ops.constructPath], [path])
  for (const digest of [`sha256:${'0'.repeat(64)}`, `preview-${pin.digest}`, '']) {
    expect(await readLocalPdfVector(file, { ...pin, digest }, signal(), parser.open)).toMatchObject({ coverage: 'not-read' })
  }
  expect(await readLocalPdfVector({ ...file, size: 20 * 1024 * 1024 }, pin, signal(), parser.open)).toMatchObject({ coverage: 'not-read' })
  expect(parser.open).not.toHaveBeenCalled()
})

it('preserves every ordered straight vertex from one connected open path', async () => {
  const multi = [ops.stroke, [new Float32Array([0, 20, 20, 1, 60, 20, 1, 60, 60, 1, 100, 80])], new Float32Array([20, 20, 100, 80])]
  const parser = document([ops.constructPath], [multi])
  const target = { ...pin, page: 13 }
  expect(await readLocalPdfVector(file, target, signal(), parser.open)).toEqual({
    coverage: 'suggestion', pin: target, pageSize: { x: 120, y: 100 },
    points: [{ x: 20, y: 20 }, { x: 60, y: 20 }, { x: 60, y: 60 }, { x: 100, y: 80 }],
  })
  expect(parser.getPage.mock.calls).toEqual([[13]])
})

it('does not guess at multiple draws or unsupported transforms, text, glyphs, images or clipping', async () => {
  const double = document([ops.constructPath, ops.constructPath], [path, path])
  expect(await readLocalPdfVector(file, pin, signal(), double.open)).toMatchObject({ coverage: 'ambiguous', reason: expect.stringMatching(/does not guess/u) })
  // A single valid path followed by an unrecognised display instruction is unsafe too.
  for (const other of [12, 31, 44, 85, 29]) {
    const parser = document([ops.constructPath, other], [path, []])
    expect(await readLocalPdfVector(file, pin, signal(), parser.open)).toMatchObject({ coverage: 'unsupported' })
  }
})

it('does not reinterpret a crossing, returned segment, or excessive vertex path', async () => {
  const cases = [
    { points: [[10, 10], [80, 80], [80, 10], [10, 80]], result: 'unsupported' },
    { points: [[20, 30], [60, 30], [40, 30]], result: 'unsupported' },
    { points: [[20, 30], [60, 30], [20, 30]], result: 'unsupported' },
    { points: Array.from({ length: 17 }, (_, i) => [i * 3, 10]), result: 'partial' },
  ]
  for (const { points, result } of cases) {
    const xs = points.map(([x]) => x!), ys = points.map(([, y]) => y!)
    const args = [ops.stroke, [new Float32Array(points.flatMap(([x, y], i) => [i ? 1 : 0, x!, y!]))],
      new Float32Array([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])]
    expect(await readLocalPdfVector(file, pin, signal(), document([ops.constructPath], [args]).open)).toMatchObject({ coverage: result })
  }
})

it('rejects closed, compound, filled, off-page or malformed path buffers', async () => {
  const offPage = [ops.stroke, [new Float32Array([0, 20, 30, 1, 130, 50])], new Float32Array([20, 30, 130, 50])]
  const closed = [ops.stroke, [new Float32Array([0, 20, 30, 1, 60, 50, 4])], path[2]]
  const compound = [ops.stroke, [new Float32Array([0, 20, 30, 1, 60, 50, 0, 0, 0, 1, 4, 5])], path[2]]
  for (const args of [offPage, closed, compound, [22, path[1], path[2]], [ops.stroke, path[1], new Float32Array(4)], null]) {
    expect(await readLocalPdfVector(file, pin, signal(), document([ops.constructPath], [args]).open)).toMatchObject({ coverage: 'unsupported' })
  }
})

it('does not inspect unknown renderer versions, unsupported page coordinates or an incomplete operator list', async () => {
  for (const change of [{ rotate: 90 }, { userUnit: 2 }, { view: [1, 0, 120, 100] }, { version: '6.5.439' }]) {
    const parser = document([ops.constructPath], [path], change)
    expect(await readLocalPdfVector(file, pin, signal(), parser.open)).toMatchObject({ coverage: 'unsupported' })
    expect(parser.getOperatorList).not.toHaveBeenCalled()
  }
  const large = document(Array(130).fill(ops.save), Array(130).fill(null))
  expect(await readLocalPdfVector(file, pin, signal(), large.open)).toMatchObject({ coverage: 'partial' })
  const empty = document([], [])
  expect(await readLocalPdfVector(file, pin, signal(), empty.open)).toMatchObject({ coverage: 'no-suggestion' })
})
