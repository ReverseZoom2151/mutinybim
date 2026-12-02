/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, type DrawingUnderlay } from '@permitzip/bim-kernel'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { ReferenceMeasurements } from '../src/editor/spaces/ReferenceMeasurements'
import { readReferencePdf } from '../src/editor/spaces/reference-pdf'

jest.mock('../src/editor/spaces/reference-pdf')

const digest = `sha256:${'f'.repeat(64)}`
const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const point = (x: number, y: number) => ({ x, y })
const bounds = [point(10, 10), point(50, 10), point(50, 40), point(10, 40)]
const deductionPoints = [point(20, 20), point(20, 30), point(30, 30), point(30, 20)]
const underlay: DrawingUnderlay = {
  id: asElementId('underlay'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
  source: { format: 'pdf', page: 1, provider: 'local', ref: 'synthetic', name: 'Synthetic plan.pdf', sourceDigest: digest },
  calibration: { sourceOrigin: point(10, 10), modelOrigin: point(0, 0), rotationDeg: 0, method: 'two_points', mmPerUnit: 100 },
}

Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:verified' })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })

function enter(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function pick(p: { x: number; y: number }) {
  enter('Page x in points', String(p.x))
  enter('Page y in points from bottom', String(p.y))
  fireEvent.click(screen.getByRole('button', { name: 'Add page point' }))
}

it.each(['light', 'dark'] as const)('records one deduction from the keyboard only if it stays inside the area in %s', async (colorScheme) => {
  jest.mocked(readReferencePdf).mockResolvedValue({
    digest, blob: new Blob(['synthetic'], { type: 'image/svg+xml' }),
    info: { fileId: 'synthetic', name: 'Synthetic plan.pdf', format: 'pdf', page: 1, pageCount: 1, width: 120, height: 120, imageUrl: '/synthetic.svg', lineworkUrl: null },
  })
  const submit = jest.fn(() => null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="deduction-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={underlay} submit={submit} editBlocked={null} />
  </EditorHostProvider></MutinyThemeProvider>)
  expect(screen.getByTestId('deduction-theme').getAttribute('data-mutiny-scheme')).toBe(colorScheme)
  await screen.findByLabelText('Measurement type')
  enter('Measurement type', 'area')
  enter('Measurement name', 'Floor minus opening')
  bounds.forEach(pick)
  fireEvent.click(screen.getByRole('button', { name: 'Draw one deduction' }))
  const save = screen.getByRole('button', { name: 'Record for review' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  deductionPoints.slice(0, -1).forEach(pick)
  pick(point(50, 20))
  expect(screen.getByText(/strictly inside the outer area/)).toBeTruthy()
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Undo point' }))
  pick(deductionPoints[3]!)
  expect(screen.getByText(/Net .*gross .*deduction/i)).toBeTruthy()
  expect(save.disabled).toBe(false)
  fireEvent.click(save)
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_reference_measurement', expectedDigest: digest, expectedMmPerUnit: 100, kind: 'area', points: bounds, deductionPoints,
  }), 'Record PDF measurement'))
})
