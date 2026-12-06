/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, referenceAxesKey, referenceRegionKey, type DrawingUnderlay, type ReferenceMeasurementAxes, type ReferenceMeasurementRegion } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readReferencePdf } from '../src/editor/spaces/reference-pdf'
import type { SubmitCommand } from '../src/editor/views-sheets/types'

jest.mock('../src/editor/spaces/reference-pdf')

const digest = `sha256:${'f'.repeat(64)}`
const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const pageSize = { x: 250, y: 150 }
const anchor = (x: number, y: number) => ({ x, y })
const region: ReferenceMeasurementRegion = {
  id: 'existing-detail', label: 'Existing detail', mmPerUnit: 10,
  bounds: { min: anchor(150, 25), max: anchor(230, 80) },
  basis: { method: 'two_points', a: anchor(160, 40), b: anchor(220, 40), distanceMm: 600 },
}
const underlay: DrawingUnderlay = {
  id: asElementId('underlay'), kind: 'drawing_underlay', version: 1, authoredRev: {},
  levelId: asElementId('level'), opacityPct: 0,
  source: { format: 'pdf', page: 1, provider: 'local', ref: 'synthetic', name: 'Synthetic plan.pdf', sourceDigest: digest },
  referenceRegions: { pageSize, regions: [region] },
}

Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:verified' })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function point(x: number, y: number) {
  enter('Page x in points', String(x))
  enter('Page y in points from bottom', String(y))
  fireEvent.click(screen.getByRole('button', { name: 'Add page point' }))
}

it.each(['light', 'dark'] as const)('uses verified page coordinates to create and record a named region in %s', async (colorScheme) => {
  jest.mocked(readReferencePdf).mockResolvedValue({
    digest, blob: new Blob(['synthetic'], { type: 'image/svg+xml' }),
    info: { fileId: 'synthetic', name: 'Synthetic plan.pdf', format: 'pdf', page: 1, pageCount: 1, width: 250, height: 150, imageUrl: '/synthetic.svg', lineworkUrl: null },
  })
  const submit = jest.fn<ReturnType<SubmitCommand>, Parameters<SubmitCommand>>().mockReturnValue(null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="region-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={underlay} submit={submit} editBlocked={null} />
  </EditorHostProvider></MutinyThemeProvider>)
  expect(screen.getByTestId('region-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  await screen.findByText(/Regional scales are active/)
  fireEvent.click(screen.getByRole('button', { name: 'Add calibrated region' }))
  enter('Region name', 'Floor plan')
  point(10, 10)
  point(130, 90)
  point(20, 20)
  point(120, 20)
  enter('Known distance in millimetres', '5000')
  fireEvent.click(screen.getByRole('button', { name: 'Save region' }))
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'edit_reference_measurement_regions', expectedDigest: digest, pageSize,
    edit: expect.objectContaining({ action: 'add', label: 'Floor plan', bounds: { min: anchor(10, 10), max: anchor(130, 90) },
      basis: { method: 'two_points', a: anchor(20, 20), b: anchor(120, 20), distanceMm: 5000 } }),
  }), 'Calibrate PDF region'))
  await screen.findByLabelText('Measurement type')
  enter('Measurement type', 'length')
  enter('Measurement name', 'Detail length')
  point(160, 40)
  point(100, 40)
  expect(screen.getByText('The measurement must stay inside one calibrated PDF region.')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Record for review' }) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Undo point' }))
  point(220, 40)
  fireEvent.click(screen.getByRole('button', { name: 'Record for review' }))
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_reference_measurement', expectedDigest: digest, pageSize, expectedMmPerUnit: 10, expectedRegionKey: referenceRegionKey(region),
    label: 'Detail length', kind: 'length', points: [anchor(160, 40), anchor(220, 40)],
  }), 'Record PDF measurement'))
})

it.each(['light', 'dark'] as const)('records independent orthogonal scale evidence without enabling regions in %s', async (colorScheme) => {
  const axes: ReferenceMeasurementAxes = {
    calibrationId: 'stretched-page', pageSize, mmPerXUnit: 40, mmPerYUnit: 100,
    horizontal: { a: anchor(20, 20), b: anchor(120, 20), distanceMm: 4000 },
    vertical: { a: anchor(20, 20), b: anchor(20, 60), distanceMm: 4000 },
  }
  jest.mocked(readReferencePdf).mockResolvedValue({
    digest, blob: new Blob(['synthetic'], { type: 'image/svg+xml' }),
    info: { fileId: 'synthetic', name: 'Synthetic plan.pdf', format: 'pdf', page: 1, pageCount: 1, width: 250, height: 150, imageUrl: '/synthetic.svg', lineworkUrl: null },
  })
  const submit = jest.fn<ReturnType<SubmitCommand>, Parameters<SubmitCommand>>().mockReturnValue(null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="axis-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={{ ...underlay, referenceRegions: undefined, referenceAxes: axes }} submit={submit} editBlocked={null} />
  </EditorHostProvider></MutinyThemeProvider>)
  expect(screen.getByTestId('axis-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  await screen.findByText(/Independent X\/Y calibration is active/)
  expect(screen.queryByRole('button', { name: 'Add calibrated region' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Recalibrate X and Y' }))
  point(20, 20)
  point(120, 23)
  expect(screen.getByText(/That picked span is off axis/)).toBeTruthy()
  point(120, 20)
  point(20, 20)
  point(21, 60)
  expect(screen.getByText(/That picked span is off axis/)).toBeTruthy()
  point(20, 60)
  enter('Horizontal known distance in millimetres', '4500')
  enter('Vertical known distance in millimetres', '4700')
  fireEvent.click(screen.getByRole('button', { name: 'Check independent diagonal' }))
  point(20, 20)
  point(120, 60)
  enter('Diagonal known distance in millimetres', '5000')
  enter('Diagonal tolerance in millimetres', '1')
  expect(screen.getByText(/The independent diagonal does not match/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Save X/Y scales' }) as HTMLButtonElement).disabled).toBe(true)
  expect(submit).not.toHaveBeenCalled()
  enter('Diagonal known distance in millimetres', String(Math.hypot(4500, 4700)))
  fireEvent.click(screen.getByRole('button', { name: 'Save X/Y scales' }))
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'calibrate_reference_measurement_axes', expectedDigest: digest, pageSize,
    horizontal: { a: anchor(20, 20), b: anchor(120, 20), distanceMm: 4500 },
    vertical: { a: anchor(20, 20), b: anchor(20, 60), distanceMm: 4700 },
    diagonal: { a: anchor(20, 20), b: anchor(120, 60), distanceMm: Math.hypot(4500, 4700), toleranceMm: 1 },
  }), 'Calibrate independent PDF axes'))
  await screen.findByLabelText('Measurement type')
  enter('Measurement type', 'length')
  enter('Measurement name', 'Corrected diagonal')
  point(20, 20)
  point(120, 60)
  fireEvent.click(screen.getByRole('button', { name: 'Record for review' }))
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_reference_measurement', expectedDigest: digest, pageSize, expectedAxesKey: referenceAxesKey(axes),
    label: 'Corrected diagonal', kind: 'length', points: [anchor(20, 20), anchor(120, 60)],
  }), 'Record PDF measurement'))
  expect(submit.mock.calls.at(-1)?.[0]).not.toHaveProperty('expectedMmPerUnit')
})
