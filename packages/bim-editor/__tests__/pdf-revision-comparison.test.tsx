/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { asElementId, type DrawingUnderlay, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { PdfRevisionComparison } from '../src/editor/spaces/PdfRevisionComparison'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'

const later = { format: 'pdf', page: 2, provider: 'local', ref: 'placed', name: 'Plan.pdf', sourceDigest: `sha256:${'b'.repeat(64)}` } as const
const earlier = { ...later, page: 1, ref: 'prior', name: 'Earlier plan.pdf', sourceDigest: `sha256:${'a'.repeat(64)}` } as const
const third = { ...later, ref: 'third', name: 'Third plan.pdf', sourceDigest: `sha256:${'c'.repeat(64)}` } as const
const history: ReferenceMeasurement = {
  id: 'm', label: 'Reviewed length', kind: 'length', source: earlier, pageSize: { x: 120, y: 100 }, points: [{ x: 30, y: 40 }, { x: 30, y: 80 }],
  calibration: { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, rotationDeg: 0, mmPerUnit: 50, method: 'two_points' },
  quantity: { kind: 'length', value: 2 }, review: 'accepted',
}
const drawing: DrawingUnderlay = Object.freeze({
  id: asElementId('u'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'), source: later, referenceMeasurements: [history],
})
const objectUrl = jest.fn((blob: Blob) => `blob:preview-${blob.size}`)
const revokeUrl = jest.fn()
const previousFetch = globalThis.fetch
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: objectUrl })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeUrl })
beforeEach(() => {
  objectUrl.mockClear()
  revokeUrl.mockClear()
  globalThis.fetch = jest.fn(async (url: Parameters<typeof fetch>[0]) => ({
    ok: true, blob: async () => new Blob([String(url).includes('prior') ? 'left' : 'right'], { type: 'image/png' }),
  } as Response))
})
afterAll(() => { globalThis.fetch = previousFetch })

function show(theme: 'light' | 'dark', changedEarlier?: 'before' | 'during', withThird = false) {
  let earlierReads = 0
  const pageInfo = jest.fn(async ({ fileId, page }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) => {
    const source = fileId === earlier.ref ? earlier : fileId === third.ref ? third : later
    if (fileId === earlier.ref) earlierReads++
    const changed = fileId === earlier.ref && (changedEarlier === 'before' || (changedEarlier === 'during' && earlierReads > 1))
    return jsonAnswer({ fileId, name: source.name, page, pageCount: 2, format: 'pdf', width: 120, height: 100, imageUrl: `/${fileId}.png`, lineworkUrl: null,
      sourceDigest: changed ? later.sourceDigest : source.sourceDigest })
  })
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: {
    pageInfo, candidates: async () => jsonAnswer({ files: [] }), linework: async () => jsonAnswer({ segments: [] }),
  } })
  render(<MutinyThemeProvider colorScheme={theme} data-testid="alignment-theme"><EditorHostProvider host={host}>
    <PdfRevisionComparison projectId="demo" underlays={withThird ? [drawing, { ...drawing, id: asElementId('u3'), source: third }] : [drawing]} />
  </EditorHostProvider></MutinyThemeProvider>)
  return pageInfo
}

function input(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function independentPoint(side: 'Earlier' | 'Later', x: string, y: string) {
  input(`${side} check point x`, x)
  input(`${side} check point y`, y)
  fireEvent.click(screen.getByRole('button', { name: `Add ${side.toLowerCase()} check point` }))
}

async function downloadLatestAlignment() {
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Download alignment review' }))
    const receipt = objectUrl.mock.calls.filter(([blob]) => blob.type === 'application/json').at(-1)?.[0]
    return await new Promise<unknown>((resolve, reject) => {
      const read = new FileReader()
      read.onload = () => resolve(JSON.parse(String(read.result)))
      read.onerror = reject
      read.readAsText(receipt!)
    })
  } finally { click.mockRestore() }
}

function choose(side: 'Earlier' | 'Later', digest: string) {
  const select = screen.getByLabelText(`${side} pinned page`)
  const option = within(select).getByRole('option', { name: new RegExp(digest.slice(-10)) }) as HTMLOptionElement
  fireEvent.change(select, { target: { value: option.value } })
}

function anchor(side: 'Earlier' | 'Later', x: string, y: string) {
  fireEvent.change(screen.getByLabelText(`${side} anchor x`), { target: { value: x } })
  fireEvent.change(screen.getByLabelText(`${side} anchor y`), { target: { value: y } })
  fireEvent.click(screen.getByRole('button', { name: `Add ${side.toLowerCase()} anchor` }))
}

it.each(['light', 'dark'] as const)('compares verified historical and current pages and exports the keyed anchors in %s', async (scheme) => {
  const pageInfo = show(scheme)
  expect(screen.getByTestId('alignment-theme').getAttribute('data-mutiny-scheme')).toBe(scheme)
  expect(pageInfo).not.toHaveBeenCalled()
  choose('Earlier', earlier.sourceDigest)
  choose('Later', earlier.sourceDigest)
  expect(screen.getByText(/Choose two different pinned revisions/)).toBeTruthy()
  expect(pageInfo).not.toHaveBeenCalled()
  choose('Later', later.sourceDigest)
  await screen.findByRole('img', { name: 'Earlier verified PDF preview' })
  for (const { ref, page } of [earlier, later]) {
    expect(pageInfo.mock.calls.filter(([input]) => input.fileId === ref)).toEqual([
      [{ projectId: 'demo', fileId: ref, page }], [{ projectId: 'demo', fileId: ref, page }],
    ])
  }
  anchor('Earlier', '30', '40'); anchor('Earlier', '30', '80')
  anchor('Later', '10', '20'); anchor('Later', '10', '20')
  expect(screen.getByText(/at least 8 PDF points/)).toBeTruthy()
  expect(screen.queryByRole('img', { name: 'Aligned PDF revision preview' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Undo later anchor' }))
  anchor('Later', '50', '20')
  const overlay = await screen.findByRole('img', { name: 'Aligned PDF revision preview' })
  expect(overlay.querySelectorAll('image')).toHaveLength(2)
  expect(overlay.querySelectorAll('image')[1]?.getAttribute('transform')).toBe('matrix(0 -1 1 0 -50 70)')
  expect(screen.getByText(/90.00° rotation/)).toBeTruthy()
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Download alignment review' }))
    const receipt = objectUrl.mock.calls.find(([blob]) => blob.type === 'application/json')?.[0]
    expect(receipt).toBeDefined()
    const json = await new Promise<unknown>((resolve, reject) => {
      const read = new FileReader()
      read.onload = () => resolve(JSON.parse(String(read.result)))
      read.onerror = reject
      read.readAsText(receipt!)
    })
    expect(json).toMatchObject({
      status: 'comparison-only', earlier: { source: earlier, anchors: [{ x: 30, y: 40 }, { x: 30, y: 80 }] },
      later: { source: later, anchors: [{ x: 10, y: 20 }, { x: 50, y: 20 }] }, laterToEarlier: { angleDeg: 90, secondAnchorResidual: 0 },
    })
  } finally { click.mockRestore() }
  expect(drawing.referenceMeasurements).toEqual([history])
})

it.each(['before', 'during'] as const)('does not open a replacement when a pinned source changes %s the preview fetch', async (when) => {
  show('light', when)
  choose('Earlier', earlier.sourceDigest)
  choose('Later', later.sourceDigest)
  expect(await screen.findByText('Comparison unavailable')).toBeTruthy()
  expect(screen.getByText(/Earlier revision unavailable.*No other source was substituted/)).toBeTruthy()
  expect(screen.queryByLabelText('Earlier anchor x')).toBeNull()
  expect(objectUrl).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('reports an independent mismatch despite a zero-residual two-point fit in %s', async (scheme) => {
  show(scheme)
  expect(screen.getByText(/^Unpaired/)).toBeTruthy()
  choose('Earlier', earlier.sourceDigest)
  choose('Later', later.sourceDigest)
  await screen.findByRole('img', { name: 'Earlier verified PDF preview' })
  anchor('Earlier', '20', '50'); anchor('Earlier', '90', '50')
  anchor('Later', '20', '50'); anchor('Later', '90', '50')
  expect(screen.getByText(/Name changed. Page number changed. Source location changed/)).toBeTruthy()
  expect(screen.getByText(/Second alignment anchor offset 0.00/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Check independent revision point' }))
  expect(screen.getByText(/Independent control not checked/)).toBeTruthy()
  const check = (side: 'Earlier' | 'Later', y: string) => {
    fireEvent.change(screen.getByLabelText(`${side} check point x`), { target: { value: '50' } })
    fireEvent.change(screen.getByLabelText(`${side} check point y`), { target: { value: y } })
    fireEvent.click(screen.getByRole('button', { name: `Add ${side.toLowerCase()} check point` }))
  }
  check('Earlier', '65')
  check('Later', '35')
  expect(screen.getByText(/Independent control mismatch. Offset 30.00 PDF points./)).toBeTruthy()
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Download alignment review' }))
    const receipt = objectUrl.mock.calls.find(([blob]) => blob.type === 'application/json')?.[0]
    const json = await new Promise<unknown>((resolve, reject) => {
      const read = new FileReader()
      read.onload = () => resolve(JSON.parse(String(read.result)))
      read.onerror = reject
      read.readAsText(receipt!)
    })
    expect(json).toMatchObject({
      status: 'comparison-only', earlier: { source: earlier }, later: { source: later },
      destination: { nameChanged: true, pageChanged: true, locatorChanged: true },
      independentControl: { earlierPoint: { x: 50, y: 65 }, laterPoint: { x: 50, y: 35 }, result: { status: 'mismatch', offsetPt: 30 } },
    })
  } finally { click.mockRestore() }
  fireEvent.click(screen.getByRole('button', { name: 'Clear later check point' }))
  check('Later', '65')
  expect(screen.getByText(/Independent control within tolerance. Offset 0.00 PDF points./)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Undo later anchor' }))
  anchor('Later', '90', '50')
  expect(screen.getByText(/Independent control not checked/)).toBeTruthy()
  expect(drawing.referenceMeasurements).toEqual([history])
})

it.each(['light', 'dark'] as const)('classifies only a manual landmark in its common reviewed area in %s', async (scheme) => {
  const pageInfo = show(scheme, undefined, true)
  expect(screen.getByTestId('alignment-theme').getAttribute('data-mutiny-scheme')).toBe(scheme)
  choose('Earlier', earlier.sourceDigest); choose('Later', later.sourceDigest)
  await screen.findByRole('img', { name: 'Earlier verified PDF preview' })
  anchor('Earlier', '20', '50'); anchor('Earlier', '90', '50')
  anchor('Later', '30', '55'); anchor('Later', '100', '55')
  fireEvent.click(screen.getByRole('button', { name: 'Review landmark correspondence' }))
  expect(screen.getByText('Indeterminate. Check the alignment against an independent control first.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Check independent revision point' }))
  independentPoint('Earlier', '50', '80'); independentPoint('Later', '60', '85')
  fireEvent.click(screen.getByRole('button', { name: 'Review landmark correspondence' }))
  for (const [label, value] of Object.entries({ 'Landmark name': 'Opening edge', 'Reviewed area minimum x': '25', 'Reviewed area minimum y': '15',
    'Reviewed area maximum x': '85', 'Reviewed area maximum y': '45', 'Reviewer observation': 'same_landmark',
    'Earlier landmark x': '40', 'Earlier landmark y': '30', 'Later landmark x': '50', 'Later landmark y': '35' })) input(label, value)
  expect(screen.getByText('Unchanged location within tolerance. Offset 0.00 PDF points.')).toBeTruthy()
  input('Later landmark x', '61')
  expect(screen.getByText('Moved. Offset 11.00 PDF points.')).toBeTruthy()
  expect(await downloadLatestAlignment()).toMatchObject({
    status: 'comparison-only', earlier: { source: earlier, anchors: [{ x: 20, y: 50 }, { x: 90, y: 50 }] }, later: { source: later },
    independentControl: { earlierPoint: { x: 50, y: 80 }, laterPoint: { x: 60, y: 85 }, result: { status: 'within-tolerance' } },
    landmarkCorrespondence: { scope: 'one_reviewer_selected_landmark', name: 'Opening edge', statement: 'same_landmark', earlier: { x: 40, y: 30 },
      later: { x: 61, y: 35 }, region: { min: { x: 25, y: 15 }, max: { x: 85, y: 45 } }, result: { state: 'moved', displacementPt: 11 } },
  })
  input('Reviewer observation', 'possible_duplicate')
  expect(screen.getByText('Indeterminate. A possible duplicate makes the correspondence unclear.')).toBeTruthy()
  input('Reviewer observation', 'earlier_absence_reviewed')
  expect(screen.queryByLabelText('Earlier landmark x')).toBeNull()
  input('Later landmark x', '50'); input('Later landmark y', '35')
  expect(screen.getByText('New in the reviewed area, based on the reviewer’s earlier-absence observation.')).toBeTruthy()
  expect(await downloadLatestAlignment()).toMatchObject({ landmarkCorrespondence: { statement: 'earlier_absence_reviewed', result: { state: 'new' } } })
  input('Reviewed area maximum x', '115')
  expect(screen.getByText('Indeterminate. Enter a positive rectangle fully visible on both aligned pages.')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Clear later check point' }))
  expect(screen.queryByRole('region', { name: 'Landmark review' })).toBeNull()
  choose('Earlier', later.sourceDigest); choose('Later', third.sourceDigest)
  await screen.findByRole('img', { name: 'Later verified PDF preview' })
  expect(screen.queryByRole('region', { name: 'Landmark review' })).toBeNull()
  expect(pageInfo.mock.calls.filter(([request]) => request.fileId === third.ref)).toHaveLength(2)
  anchor('Earlier', '30', '55'); anchor('Earlier', '100', '55')
  anchor('Later', '27', '58'); anchor('Later', '97', '58')
  fireEvent.click(screen.getByRole('button', { name: 'Check independent revision point' }))
  independentPoint('Earlier', '60', '85'); independentPoint('Later', '57', '88')
  fireEvent.click(screen.getByRole('button', { name: 'Review landmark correspondence' }))
  for (const [label, value] of Object.entries({ 'Landmark name': 'Opening edge', 'Reviewed area minimum x': '35', 'Reviewed area minimum y': '20',
    'Reviewed area maximum x': '95', 'Reviewed area maximum y': '50', 'Reviewer observation': 'same_landmark',
    'Earlier landmark x': '61', 'Earlier landmark y': '35', 'Later landmark x': '58', 'Later landmark y': '38' })) input(label, value)
  expect(screen.getByText('Unchanged location within tolerance. Offset 0.00 PDF points.')).toBeTruthy()
  expect(await downloadLatestAlignment()).toMatchObject({ earlier: { source: later }, later: { source: third },
    landmarkCorrespondence: { result: { state: 'unchanged', displacementPt: 0 }, earlier: { x: 61, y: 35 } } })
  expect(drawing.referenceMeasurements).toEqual([history])
})
