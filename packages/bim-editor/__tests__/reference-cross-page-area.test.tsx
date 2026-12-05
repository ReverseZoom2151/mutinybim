/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, measureCrossPageReferenceArea, measureReferenceCompoundArea, type DrawingUnderlay, type ReferenceAreaRegion } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { CrossPageAreaMeasurements } from '../src/editor/spaces/CrossPageAreaMeasurements'
import { observeReferencePage } from '../src/editor/spaces/reference-pdf'

jest.mock('../src/editor/spaces/reference-pdf')
const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const digest = 'sha256:' + '3'.repeat(64)
const pageSize = { x: 120, y: 120 }
const point = (x: number, y: number) => ({ x, y })
const regions: ReferenceAreaRegion[] = [{
  points: [point(10, 10), point(50, 10), point(50, 40), point(10, 40)],
  deductions: [[point(20, 20), point(30, 20), point(30, 30), point(20, 30)]],
}]

function underlay(page: number, mmPerUnit: number): DrawingUnderlay {
  const shape = measureReferenceCompoundArea(regions, pageSize, mmPerUnit)
  if (typeof shape === 'string') throw new Error(shape)
  const source = { format: 'pdf', page, provider: 'local', ref: 'synthetic', name: 'Plans', sourceDigest: digest } as const
  const calibration = { sourceOrigin: point(10, 10), modelOrigin: point(0, 0), rotationDeg: 0, method: 'two_points', mmPerUnit } as const
  return {
    id: asElementId('pdf-' + page), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
    source, calibration,
    referenceMeasurements: [{ id: 'area-' + page, label: 'Floor ' + page, source, calibration, pageSize,
      kind: 'area', review: 'accepted', points: regions[0]!.points, quantity: shape.net, compoundArea: shape }],
  }
}

const first = underlay(1, 100), second = underlay(2, 50)
const independent = underlay(3, 100)
const independentSource = { ...independent.referenceMeasurements![0]!.source, ref: 'another-file',
  name: 'Annex', sourceDigest: 'sha256:' + '4'.repeat(64) }
const otherFile: DrawingUnderlay = { ...independent, source: independentSource,
  referenceMeasurements: [{ ...independent.referenceMeasurements![0]!, source: independentSource }] }
const pages = [first, second, otherFile]

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function setup(colorScheme: 'light' | 'dark', editBlocked: string | null = null) {
  const submit = jest.fn(() => null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="page-area-theme"><EditorHostProvider host={host}>
    <CrossPageAreaMeasurements projectId="demo" first={first} underlays={pages} submit={submit} editBlocked={editBlocked} />
  </EditorHostProvider></MutinyThemeProvider>)
  expect(screen.getByTestId('page-area-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  return submit
}

function choose() {
  enter('Area on this page', 'area-1')
  enter('Second registered PDF page', second.id)
  enter('Area on the second page', 'area-2')
  enter('Combined area name', 'Separate floors')
  fireEvent.click(screen.getByRole('button', { name: 'Record two pages for review' }))
}

it.each(['light', 'dark'] as const)('shows exact page evidence and records only after reading both pinned pages in %s', async (scheme) => {
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, u) => ({ underlayId: u.id, digest, pageSize }))
  const submit = setup(scheme)
  expect(screen.queryByRole('option', { name: /page 3/ })).toBeNull()
  choose()
  expect(screen.getByText(/not aligned and overlaps are not checked across pages/)).toBeTruthy()
  expect(screen.getByText(/page 1.*100 mm per PDF point/)).toBeTruthy()
  expect(screen.getByText(/page 2.*50 mm per PDF point/)).toBeTruthy()
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_cross_page_reference_area', underlayId: first.id, firstMeasurementId: 'area-1',
    secondUnderlayId: second.id, secondMeasurementId: 'area-2',
    observedPages: [{ underlayId: first.id, digest, pageSize }, { underlayId: second.id, digest, pageSize }],
  }), 'Record area across PDF pages for review'))
})

it('does not submit if the second page is unreadable or has mismatched size', async () => {
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, u) => {
    if (u.id === second.id) throw new Error('Second page not available.')
    return { underlayId: u.id, digest, pageSize }
  })
  const submit = setup('light')
  choose()
  expect((await screen.findByRole('alert')).textContent).toMatch(/Second page not available/)
  expect(submit).not.toHaveBeenCalled()
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, u) =>
    ({ underlayId: u.id, digest, pageSize: u.id === second.id ? { x: 121, y: 120 } : pageSize }))
  fireEvent.click(screen.getByRole('button', { name: 'Record two pages for review' }))
  await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/does not match the saved PDF revision and page size/))
  expect(submit).not.toHaveBeenCalled()
})

it('has no mutation controls when editing is unavailable', () => {
  const submit = setup('dark', 'Read only')
  expect(screen.queryByRole('button', { name: 'Record two pages for review' })).toBeNull()
  expect(submit).not.toHaveBeenCalled()
})

it.each(['light', 'dark'] as const)('checks three registered pages, refuses a bad control, and submits all source pins in %s', async (scheme) => {
  jest.mocked(observeReferencePage).mockReset()
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, u) => ({ underlayId: u.id, digest: u.source.sourceDigest!, pageSize }))
  const submit = setup(scheme)
  enter('Combine PDF areas by', 'aligned_union')
  enter('Area on this page', 'area-1')
  for (const [page, areaId] of [[second, 'area-2'], [otherFile, 'area-3']] as const) {
    enter('Second registered PDF page', page.id)
    enter('Area on the second page', areaId)
    fireEvent.click(screen.getByRole('button', { name: 'Add selected page' }))
  }
  enter('Combined area name', 'Reviewed extent')
  enter('Maximum control residual (mm)', '0.05')
  enter('Common model control A (mm)', '0, 0')
  enter('Common model control B (mm)', '1000, 1000')
  for (const page of pages) {
    const description = `${page.source.name} page ${page.source.page} (${page.id})`
    enter(`${description} control A (PDF points)`, '10, 10')
    enter(`${description} control B (PDF points)`, page.id === second.id ? '30, 30' : '20, 20')
  }
  enter('Annex page 3 (pdf-3) control B (PDF points)', '21, 20')
  expect(screen.getByText(/misses the shared controls/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Record source areas for review' }))
  expect(observeReferencePage).not.toHaveBeenCalled()
  expect(submit).not.toHaveBeenCalled()

  enter('Annex page 3 (pdf-3) control B (PDF points)', '20, 20')
  expect(screen.getByText(/overlap counted once/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Record source areas for review' }))
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_cross_source_reference_area', mode: 'aligned_union',
    components: pages.map((page, index) => ({ underlayId: page.id, measurementId: 'area-' + (index + 1) })),
    observedPages: pages.map((page) => ({ underlayId: page.id, digest: page.source.sourceDigest, pageSize })),
  }), 'Record area across source files for review'))
})


it('re-reads both pages on explicit acceptance and refuses a stale first page', async () => {
  const component = first.referenceMeasurements![0]!
  const area = measureCrossPageReferenceArea(first, component, second, second.referenceMeasurements![0]!)
  if (typeof area === 'string') throw new Error(area)
  const withCombined: DrawingUnderlay = { ...first, referenceMeasurements: [component, {
    ...component, id: 'combined', label: 'Combined floor area', points: [], crossPageArea: area, quantity: area.net, review: 'pending',
  }] }
  const submit = jest.fn(() => null)
  render(<MutinyThemeProvider colorScheme="dark"><EditorHostProvider host={host}>
    <CrossPageAreaMeasurements projectId="demo" first={withCombined} underlays={[withCombined, second]} submit={submit} editBlocked={null} />
  </EditorHostProvider></MutinyThemeProvider>)
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, u) => ({
    underlayId: u.id, digest: u.id === first.id ? 'sha256:' + '4'.repeat(64) : digest, pageSize,
  }))
  enter('Cross-page review reason', 'Two separate floors checked.')
  fireEvent.click(screen.getByRole('button', { name: 'Accept both pages' }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/does not match the saved PDF revision and page size/)
  expect(submit).not.toHaveBeenCalled()
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, u) => ({ underlayId: u.id, digest, pageSize }))
  fireEvent.click(screen.getByRole('button', { name: 'Accept both pages' }))
  await waitFor(() => expect(submit).toHaveBeenCalledWith({
    type: 'review_reference_measurement', underlayId: first.id, measurementId: 'combined', review: 'accepted', note: 'Two separate floors checked.',
    observedPages: [{ underlayId: first.id, digest, pageSize }, { underlayId: second.id, digest, pageSize }],
  }, 'Review area across PDF pages'))
})
