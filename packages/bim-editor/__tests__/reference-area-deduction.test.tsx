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
  fireEvent.click(screen.getByRole('button', { name: 'Add deduction' }))
  const save = screen.getByRole('button', { name: 'Record for review' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  deductionPoints.slice(0, -1).forEach(pick)
  pick(point(50, 20))
  expect(screen.getByText(/strictly inside the outer area/)).toBeTruthy()
  expect(save.disabled).toBe(true)
  fireEvent.click(screen.getByRole('button', { name: 'Undo point' }))
  pick(deductionPoints[3]!)
  expect(screen.getByText(/Net .*gross .*deducted/i)).toBeTruthy()
  expect(save.disabled).toBe(false)
  fireEvent.click(save)
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_reference_measurement', expectedDigest: digest, expectedMmPerUnit: 100, kind: 'area', points: bounds, deductionPoints,
  }), 'Record PDF measurement'))
})

it.each(['light', 'dark'] as const)('picks two separate regions and multiple deductions from the preview in %s', async (colorScheme) => {
  const page = {
    digest, blob: new Blob(['synthetic'], { type: 'image/svg+xml' }),
    info: { fileId: 'synthetic', name: 'Synthetic plan.pdf', format: 'pdf' as const, page: 1, pageCount: 1, width: 120, height: 120, imageUrl: '/synthetic.svg', lineworkUrl: null },
  }
  jest.mocked(readReferencePdf).mockResolvedValue(page)
  const submit = jest.fn(() => null)
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="compound-theme"><EditorHostProvider host={host}>
    <ReferenceMeasurements projectId="demo" underlay={underlay} submit={submit} editBlocked={null} />
  </EditorHostProvider></MutinyThemeProvider>)
  expect(screen.getByTestId('compound-theme')).toHaveAttribute('data-mutiny-scheme', colorScheme)
  const image = await screen.findByRole('img', { name: 'Synthetic plan.pdf page 1' })
  jest.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 20, 120, 120))
  const clickPage = (p: { x: number; y: number }) => fireEvent.click(image, { clientX: p.x + 10, clientY: 140 - p.y })
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  enter('Measurement type', 'area')
  enter('Measurement name', 'Net floor')
  bounds.forEach(clickPage)
  click('Add deduction')
  deductionPoints.forEach(clickPage)
  click('Add deduction')
  const secondDeduction = [point(35, 20), point(40, 20), point(40, 30), point(35, 30)]
  secondDeduction.forEach(clickPage)
  click('Add separate region')
  expect(screen.getByRole('button', { name: 'Record for review' })).toBeDisabled()
  const secondRegion = [point(65, 10), point(95, 10), point(95, 30), point(65, 30)]
  secondRegion.forEach(clickPage)
  click('Add deduction')
  const thirdDeduction = [point(70, 15), point(80, 15), point(80, 20), point(70, 20)]
  thirdDeduction.forEach(clickPage)
  expect(screen.getByText(/Net 16.*gross 18.*deducted 2/i)).toBeInTheDocument()
  expect(image.parentElement?.querySelectorAll('polygon')).toHaveLength(5)
  expect(image.parentElement?.querySelectorAll('polygon[stroke-dasharray]')).toHaveLength(3)
  expect(submit).not.toHaveBeenCalled()
  if (colorScheme === 'dark') {
    jest.mocked(readReferencePdf).mockResolvedValueOnce({ ...page, digest: `sha256:${'a'.repeat(64)}` })
    click('Record for review')
    await screen.findByRole('alert')
    expect(screen.getByRole('alert')).toHaveTextContent('The PDF page changed')
    expect(submit).not.toHaveBeenCalled()
    return
  }
  click('Record for review')
  const near = (ps: readonly { x: number; y: number }[]) => ps.map((p) => ({ x: expect.closeTo(p.x, 6), y: expect.closeTo(p.y, 6) }))
  await waitFor(() => expect(submit).toHaveBeenCalledWith(expect.objectContaining({
    type: 'record_reference_measurement', expectedDigest: digest, expectedMmPerUnit: 100, points: near(bounds),
    compoundArea: {
      primaryDeductions: [near(deductionPoints), near(secondDeduction)],
      additionalRegions: [{ points: near(secondRegion), deductions: [near(thirdDeduction)] }],
    },
  }), 'Record PDF measurement'))
})
