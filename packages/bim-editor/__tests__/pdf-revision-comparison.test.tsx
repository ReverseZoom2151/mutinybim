/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, measureReferenceCompoundArea, type DrawingUnderlay, type ModelState, type ReferenceMeasurement } from '@permitzip/bim-kernel'
import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { PdfRevisionComparison } from '../src/editor/spaces/PdfRevisionComparison'
import type { PdfCarryForwardContext } from '../src/editor/spaces/ReviewedPdfCarryForward'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'

const later = { format: 'pdf', page: 2, provider: 'local', ref: 'placed', name: 'Plan.pdf', sourceDigest: `sha256:${'b'.repeat(64)}` } as const
const earlier = { ...later, page: 1, ref: 'prior', sourceDigest: `sha256:${'a'.repeat(64)}` } as const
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

function show(theme: 'light' | 'dark', changedEarlier?: 'before' | 'during' | 'on-approval', referenceMeasurements = drawing.referenceMeasurements, carry?: PdfCarryForwardContext, whenReverifying?: () => void) {
  let earlierReads = 0
  const pageInfo = jest.fn(async ({ fileId, page }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) => {
    const source = fileId === earlier.ref ? earlier : later
    if (fileId === earlier.ref && ++earlierReads === 3) whenReverifying?.()
    const changed = fileId === earlier.ref && (changedEarlier === 'before' || (changedEarlier === 'during' && earlierReads > 1) ||
      (changedEarlier === 'on-approval' && earlierReads > 2))
    return jsonAnswer({ fileId, name: source.name, page, pageCount: 2, format: 'pdf', width: 120, height: 100, imageUrl: `/${fileId}.png`, lineworkUrl: null,
      sourceDigest: changed ? later.sourceDigest : source.sourceDigest })
  })
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: {
    pageInfo, candidates: async () => jsonAnswer({ files: [] }), linework: async () => jsonAnswer({ segments: [] }),
  } })
  render(<MutinyThemeProvider colorScheme={theme} data-testid="alignment-theme"><EditorHostProvider host={host}>
    <PdfRevisionComparison projectId="demo" underlays={[{ ...drawing, referenceMeasurements, ...(carry ? { calibration: history.calibration } : {}) }]} carry={carry} />
  </EditorHostProvider></MutinyThemeProvider>)
  return pageInfo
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

it.each(['light', 'dark'] as const)('retains reviewed impact for two exact pinned pairs and refuses a replaced second sheet in %s', async (theme) => {
  const secondOld = { ...earlier, ref: 'side-old', name: 'Detail earlier.pdf', page: 3, sourceDigest: `sha256:${'c'.repeat(64)}` }
  const secondNew = { ...later, ref: 'side-new', name: 'Detail later.pdf', page: 4, sourceDigest: `sha256:${'d'.repeat(64)}` }
  const first = { ...drawing, referenceMeasurements: [history, { ...history, id: 'outside', label: 'Adjacent length',
    points: [{ x: 70, y: 40 }, { x: 70, y: 80 }] }] }
  const second = { ...drawing, id: asElementId('u2'), source: secondNew, referenceMeasurements: [{ ...history, id: 'detail', label: 'Detail length', source: secondOld }] }
  const drawings = [first, second]
  const sources = [earlier, later, secondOld, secondNew]
  let changed = false
  const pageInfo = jest.fn(async ({ fileId, page }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) => {
    const source = sources.find((s) => s.ref === fileId)!
    return jsonAnswer({ fileId, name: source.name, page, pageCount: 4, format: 'pdf', width: 120, height: 100,
      imageUrl: `/${fileId}.png`, lineworkUrl: null, sourceDigest: changed && fileId === secondNew.ref ? earlier.sourceDigest : source.sourceDigest })
  })
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: {
    pageInfo, candidates: async () => jsonAnswer({ files: [] }), linework: async () => jsonAnswer({ segments: [] }),
  } })
  const submit = jest.fn(() => null)
  const saved = (): ModelState => ({ modelId: 'demo', revision: asRevision(12), settings: DEFAULT_SETTINGS, connections: [], elements: { u: first, u2: second } })
  const fixture = (underlays: readonly DrawingUnderlay[]) => <MutinyThemeProvider colorScheme={theme} data-testid="impact-set-theme"><EditorHostProvider host={host}>
    <PdfRevisionComparison projectId="demo" underlays={underlays} carry={{ submit, editBlocked: null, readConfirmed: saved }} />
  </EditorHostProvider></MutinyThemeProvider>
  const view = render(fixture(drawings))
  expect(screen.getByTestId('impact-set-theme')).toHaveAttribute('data-mutiny-scheme', theme)
  async function keep(a: string, b: string, x: number) {
    choose('Earlier', a)
    choose('Later', b)
    await screen.findByRole('img', { name: 'Earlier verified PDF preview' })
    for (const side of ['Earlier', 'Later'] as const) { anchor(side, '30', '40'); anchor(side, '30', '80') }
    fireEvent.click(screen.getByRole('button', { name: 'Use this alignment to review changes' }))
    const impact = within(screen.getByRole('region', { name: 'Review measurement impact' }))
    for (const [px, y] of [[x - 2, 46], [x + 2, 52]]) {
      fireEvent.change(impact.getByLabelText('Change corner x'), { target: { value: String(px) } })
      fireEvent.change(impact.getByLabelText('Change corner y'), { target: { value: String(y) } })
      fireEvent.click(impact.getByRole('button', { name: 'Pick change corner' }))
    }
    fireEvent.click(impact.getByRole('button', { name: 'Keep pair in impact set' }))
  }
  await keep(earlier.sourceDigest, later.sourceDigest, 30)
  await keep(secondOld.sourceDigest, secondNew.sourceDigest, 70)
  const set = within(screen.getByRole('region', { name: 'PDF revision impact set' }))
  expect(set.getByText('1 measurements need fresh review · 1 marked regions')).toBeInTheDocument()
  expect(set.getByText('0 measurements need fresh review · 1 marked regions')).toBeInTheDocument()
  const download = set.getByRole('button', { name: 'Download checked impact set' })
  const clicked = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    pageInfo.mockClear()
    fireEvent.click(download)
    await waitFor(() => expect(clicked).toHaveBeenCalledTimes(1))
    expect(clicked.mock.contexts[0]?.download).toBe('pdf-revision-impact-set.json')
    expect(pageInfo.mock.calls.map(([r]) => [r.fileId, r.page])).toEqual(sources.flatMap((s) => [[s.ref, s.page], [s.ref, s.page]]))
    const write = objectUrl.mock.calls.at(-1)![0]
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsText(write)
    })
    expect(JSON.parse(data)).toMatchObject({
      status: 'comparison-only', coverage: 'marked-regions-only',
      pairs: [
        { earlier: { source: earlier }, later: { source: later }, review: { rows: [
          { measurementId: 'm', status: 'fresh-review', regions: [1] }, { measurementId: 'outside', status: 'no-marked-overlap' },
        ] } },
        { earlier: { source: secondOld }, later: { source: secondNew }, review: { rows: [{ measurementId: 'detail', status: 'no-marked-overlap' }] } },
      ],
    })
    // Same overlap result but edited evidence must be separately reviewed.
    const moved = { ...first, referenceMeasurements: [{ ...history, points: [{ x: 30, y: 41 }, { x: 30, y: 81 }] }, first.referenceMeasurements[1]!] }
    view.rerender(fixture([moved, second]))
    fireEvent.click(download)
    expect(await screen.findByText(/reviewed evidence changed/)).toBeInTheDocument()
    expect(clicked).toHaveBeenCalledTimes(1)
    view.rerender(fixture(drawings))
    changed = true
    fireEvent.click(download)
    expect(await screen.findByText(/Detail later.pdf, page 4: the exact pinned page could not be verified/)).toBeInTheDocument()
    expect(clicked).toHaveBeenCalledTimes(1)
    expect(submit).not.toHaveBeenCalled()
  } finally { clicked.mockRestore() }
})

const area: ReferenceMeasurement = {
  ...history, id: 'floor', label: 'Reviewed floor', kind: 'area', quantity: { kind: 'area', value: 1.25 },
  points: [{ x: 30, y: 50 }, { x: 30, y: 70 }, { x: 5, y: 70 }, { x: 5, y: 50 }],
}

function compoundRow(): ReferenceMeasurement {
  const box = (x0: number, y0: number, x1: number, y1: number) => ([[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const)
    .map(([x, y]) => ({ x: 50 - y, y: x + 30 }))
  const compoundArea = measureReferenceCompoundArea([
    { points: area.points, deductions: [box(24, 25, 32, 30), box(25, 34, 33, 39)] },
    { points: box(45, 20, 65, 40), deductions: [box(51, 27, 59, 32)] },
  ], area.pageSize, area.calibration.mmPerUnit)
  if (typeof compoundArea === 'string') throw new Error(compoundArea)
  return { ...area, label: 'Reviewed compound floor', quantity: compoundArea.net, compoundArea }
}

async function previewCarry(theme: 'light' | 'dark', invalid?: 'digest' | 'revision' | 'revision while verifying', measurement = area) {
  let saved: ModelState = { modelId: 'demo', revision: asRevision(12), settings: DEFAULT_SETTINGS, connections: [],
    elements: { u: { ...drawing, calibration: history.calibration, referenceMeasurements: [measurement] } } }
  const submit = jest.fn(() => null)
  const moveHead = () => { saved = { ...saved, revision: asRevision(13) } }
  const pageInfo = show(theme, invalid === 'digest' ? 'on-approval' : undefined, [measurement], {
    submit, editBlocked: null, readConfirmed: () => saved,
  }, invalid === 'revision while verifying' ? moveHead : undefined)
  expect(screen.getByTestId('alignment-theme')).toHaveAttribute('data-mutiny-scheme', theme)
  choose('Earlier', earlier.sourceDigest)
  choose('Later', later.sourceDigest)
  await screen.findByRole('img', { name: 'Earlier verified PDF preview' })
  anchor('Earlier', '30', '40'); anchor('Earlier', '30', '80')
  anchor('Later', '10', '20'); anchor('Later', '50', '20')
  fireEvent.click(screen.getByRole('button', { name: 'Use this alignment to review changes' }))
  const impact = within(screen.getByRole('region', { name: 'Review measurement impact' }))
  for (const [x, y] of [['80', '80'], ['90', '90']]) {
    fireEvent.change(impact.getByLabelText('Change corner x'), { target: { value: x } })
    fireEvent.change(impact.getByLabelText('Change corner y'), { target: { value: y } })
    fireEvent.click(impact.getByRole('button', { name: 'Pick change corner' }))
  }
  expect(impact.getByText('No marked overlap · not cleared')).toBeInTheDocument()
  const carry = within(screen.getByRole('region', { name: 'Review one area to carry forward' }))
  fireEvent.change(carry.getByLabelText('Earlier area to carry'), { target: { value: JSON.stringify(['u', measurement.id]) } })
  fireEvent.change(carry.getByLabelText('Later calibrated target'), { target: { value: 'u' } })
  expect(carry.getByRole('button', { name: 'Preview carry-forward' })).toBeDisabled()
  fireEvent.change(carry.getByLabelText('Why this area is still correct'), { target: { value: 'I checked the full floor outline.' } })
  fireEvent.click(carry.getByRole('button', { name: 'Preview carry-forward' }))
  const picture = carry.getByRole('img', { name: 'Reviewed area on the later drawing' })
  expect(picture.querySelector('polygon')).toHaveAttribute('points', '20,80 40,80 40,55 20,55')
  if (measurement.compoundArea) {
    expect(picture.querySelectorAll('polygon')).toHaveLength(5)
    expect(picture.querySelectorAll('polygon[stroke-dasharray]')).toHaveLength(3)
    expect(carry.getByText(/2 regions · 3 deductions/)).toBeInTheDocument()
  } else expect(carry.getByText(/Earlier 1\.3.*Later 1\.3/)).toBeInTheDocument()
  expect(submit).not.toHaveBeenCalled()
  if (invalid === 'revision') moveHead()
  fireEvent.click(carry.getByRole('button', { name: 'Confirm outline and record new accepted area' }))
  return { carry, submit, pageInfo, saved }
}

it.each(['light', 'dark'] as const)('records only after explicit approval and two freshly verified drawing pins in %s', async (theme) => {
  const { carry, submit, pageInfo, saved } = await previewCarry(theme)
  await carry.findByText(/Reviewed area sent for saving/)
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'carry_forward_reference_area', expectedModelId: 'demo', expectedRevision: 12, fromMeasurementId: 'floor',
    fromSource: expect.objectContaining({ ref: earlier.ref, page: earlier.page, sourceDigest: earlier.sourceDigest }),
    toSource: expect.objectContaining({ ref: later.ref, page: later.page, sourceDigest: later.sourceDigest }),
  }), 'Record reviewed PDF area')
  for (const source of [earlier, later]) expect(pageInfo.mock.calls.filter(([input]) => input.fileId === source.ref)).toHaveLength(4)
  expect((saved.elements.u as DrawingUnderlay).referenceMeasurements).toEqual([area])
})

it.each(['digest', 'revision', 'revision while verifying'] as const)('sends nothing if the %s changed after preview', async (invalid) => {
  const { carry, submit } = await previewCarry('light', invalid)
  await waitFor(() => expect(carry.getByText(/Nothing was sent/)).toBeInTheDocument())
  expect(submit).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('shows both regions and every dashed deduction before explicit compound approval in %s', async (theme) => {
  const measurement = compoundRow()
  const { carry, submit, saved } = await previewCarry(theme, undefined, measurement)
  await carry.findByText(/Reviewed area sent for saving/)
  expect(submit).toHaveBeenCalledTimes(1)
  expect(submit).toHaveBeenCalledWith(expect.objectContaining({ type: 'carry_forward_reference_area', fromMeasurementId: measurement.id, expectedRevision: 12 }), 'Record reviewed PDF area')
  expect((saved.elements.u as DrawingUnderlay).referenceMeasurements).toEqual([measurement])
})

it('does not record a reviewed compound area when a source becomes unavailable on confirmation', async () => {
  const { carry, submit } = await previewCarry('dark', 'digest', compoundRow())
  await waitFor(() => expect(carry.getByText(/Nothing was sent/)).toBeInTheDocument())
  expect(submit).not.toHaveBeenCalled()
})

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
  expect(screen.queryByRole('button', { name: 'Use this alignment to review changes' })).toBeNull()
  expect(objectUrl).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('flags only matching earlier measurements after an explicit alignment and change mark in %s', async (scheme) => {
  const missed = { ...history, id: 'missed', label: 'Other length', points: [{ x: 40, y: 75 }, { x: 40, y: 85 }] }
  const rows = [history, missed, { ...history, id: 'new', label: 'Already on later page', source: later }]
  const original = JSON.stringify(rows)
  show(scheme, undefined, rows)
  expect(screen.getByTestId('alignment-theme').getAttribute('data-mutiny-scheme')).toBe(scheme)
  choose('Earlier', earlier.sourceDigest)
  choose('Later', later.sourceDigest)
  await screen.findByRole('img', { name: 'Earlier verified PDF preview' })
  anchor('Earlier', '30', '40'); anchor('Earlier', '30', '80')
  anchor('Later', '10', '20'); anchor('Later', '50', '20')
  const impact = within(screen.getByRole('region', { name: 'Review measurement impact' }))
  expect(impact.queryByLabelText('Change corner x')).toBeNull()
  fireEvent.click(impact.getByRole('button', { name: 'Use this alignment to review changes' }))
  expect(impact.getByText(/Measurement impact not checked/)).toBeTruthy()
  function corner(x: string, y: string) {
    fireEvent.change(impact.getByLabelText('Change corner x'), { target: { value: x } })
    fireEvent.change(impact.getByLabelText('Change corner y'), { target: { value: y } })
    fireEvent.click(impact.getByRole('button', { name: 'Pick change corner' }))
  }
  corner('25', '18')
  expect(impact.queryByText('Fresh review needed')).toBeNull()
  corner('35', '22')
  expect(impact.getByText('Reviewed length').closest('li')?.textContent).toContain('Fresh review needed')
  expect(impact.getByText('Other length').closest('li')?.textContent).toContain('No marked overlap · not cleared')
  expect(impact.queryByText('Already on later page')).toBeNull()
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    fireEvent.click(impact.getByRole('button', { name: 'Download measurement impact review' }))
    const blob = objectUrl.mock.calls.find(([b]) => b.type === 'application/json')?.[0]
    const receipt = await new Promise<unknown>((resolve, reject) => {
      const read = new FileReader()
      read.onload = () => resolve(JSON.parse(String(read.result)))
      read.onerror = reject
      read.readAsText(blob!)
    })
    expect(receipt).toMatchObject({ schema: 'mutiny.pdf-revision-impact/1', status: 'comparison-only',
      earlier: { source: earlier }, later: { source: later }, impact: { approvedAlignment: true, coordinatePage: 'later',
        coverage: 'marked-regions-only', regions: [{ min: { x: 25, y: 18 }, max: { x: 35, y: 22 } }],
        review: { rows: [{ measurementId: 'm', status: 'fresh-review', regions: [1] }, { measurementId: 'missed', status: 'no-marked-overlap' }] },
      },
    })
  } finally { click.mockRestore() }
  expect(JSON.stringify(rows)).toBe(original)
  fireEvent.click(screen.getByRole('button', { name: 'Undo later anchor' }))
  anchor('Later', '50', '20')
  const replacement = within(screen.getByRole('region', { name: 'Review measurement impact' }))
  expect(replacement.getByRole('button', { name: 'Use this alignment to review changes' })).toBeTruthy()
  expect(replacement.queryByText('Fresh review needed')).toBeNull()
})
