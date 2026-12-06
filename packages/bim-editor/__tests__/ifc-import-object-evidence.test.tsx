import { fireEvent, render, screen } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { importReportSchema } from '../src/contracts/building-model/ifc-import/contract'
import { ImportReport } from '../src/editor/ifc-import/ProposeChangesDialog'

const summary = { source: { id: 'ifc-ver-1', label: 'Sample building', disciplines: [] }, converted: 1, stayLinked: 2, levelsAdded: [], classes: [], notes: [], summary: 'Converted one wall.' }
const rows = [
  { outcome: 'converted', sourceId: '000000000000000000001A', entity: 'IfcWall', name: 'West wall', elementId: 'imp.v1.000000000000000000001A', classLabel: 'Walls' },
  { outcome: 'linked', sourceId: '000000000000000000001B', entity: 'IfcBeam', name: 'Roof beam', reason: "its section isn't in the library" },
  { outcome: 'unreadable', sourceId: '000000000000000000001C', entity: 'IfcCurtainWall', name: null, reason: 'it has no shape of its own' },
] as const

it.each(['light', 'dark'] as const)('shows a wall-base repair preview without an apply action in %s', (colorScheme) => {
  const repairPreview = { kind: 'wall-base', branchModelId: 'site~proposal', revision: 3, unit: 'mm', currentElevation: 0, sourceElevation: 150, offsetAboveLevel: 150 }
  const report = importReportSchema.parse({ ...summary, objectEvidence: { rows: [{ ...rows[0], repairPreview }, rows[1]], total: 2 } })
  const view = (branchId: string) => <MutinyThemeProvider colorScheme={colorScheme}>
    <ImportReport repairBranchId={branchId} report={report} />
  </MutinyThemeProvider>
  const { rerender } = render(view('proposal'))
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${rows[0].sourceId} Converted` }))
  const preview = screen.getByRole('button', { name: 'Preview restoring the wall base' })
  expect(preview.closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(colorScheme)
  expect(screen.queryByText('Base in proposal at Rev 3')).toBeNull()
  fireEvent.click(preview)
  expect(screen.getByText('Base in proposal at Rev 3')).toBeVisible()
  expect(screen.getByText('0 mm')).toBeVisible()
  expect(screen.getAllByText('150 mm')).toHaveLength(2)
  expect(screen.getByText('(5.9055" in Properties)')).toBeVisible()
  expect(screen.getByText(/preview does not edit the proposal or the linked file/)).toBeVisible()
  expect(screen.queryByRole('button', { name: /apply|save/i })).toBeNull()
  rerender(view('other'))
  expect(screen.queryByRole('button', { name: 'Preview restoring the wall base' })).toBeNull()
  rerender(view('proposal'))
  fireEvent.click(screen.getByRole('button', { name: `${rows[1].sourceId} Still linked` }))
  expect(screen.queryByRole('button', { name: 'Preview restoring the wall base' })).toBeNull()
})

it.each(['light', 'dark'] as const)('shows accessible, selectable outcomes under the %s theme', (colorScheme) => {
  render(<MutinyThemeProvider colorScheme={colorScheme}>
    <ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows, total: 3 } })} />
  </MutinyThemeProvider>)
  const open = screen.getByRole('button', { name: 'Inspect IFC objects' })
  expect(screen.queryByLabelText('Search by IFC GlobalId')).toBeNull()
  fireEvent.click(open)
  expect(open).toHaveAttribute('aria-expanded', 'true')
  expect(open.closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(colorScheme)

  const converted = screen.getByRole('button', { name: `${rows[0].sourceId} Converted` })
  fireEvent.click(converted)
  expect(converted).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByText('Branch element ID')).toBeVisible()
  expect(screen.getByText(rows[0].elementId)).toBeVisible()
  expect(screen.getByText('Walls')).toBeVisible()
  expect(screen.getByText("Field fidelity wasn't checked for this object.")).toBeVisible()

  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: rows[1].sourceId } })
  expect(screen.queryByText('Branch element ID')).toBeNull()
  expect(converted).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: `${rows[1].sourceId} Still linked` }))
  expect(screen.getByText(rows[1].reason)).toBeVisible()
  expect(screen.queryByText('Branch element ID')).toBeNull()

  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: rows[2].sourceId } })
  fireEvent.click(screen.getByRole('button', { name: `${rows[2].sourceId} Unreadable` }))
  expect(screen.getByText(rows[2].reason)).toBeVisible()
  expect(screen.queryByText('Branch element ID')).toBeNull()
  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: '' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Outcome' }), { target: { value: 'linked' } })
  expect(screen.getAllByRole('button', { name: /Still linked|Converted|Unreadable/ })).toHaveLength(1)
})

it('pages the bounded receipt, respects case-sensitive GlobalIds, and tells the reader when search is incomplete', () => {
  const sample = Array.from({ length: 10 }, (_, i) => ({ ...rows[2], sourceId: `${rows[2].sourceId.slice(0, -1)}a${i}` }))
  render(<MutinyThemeProvider><ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows: sample, total: 30 } })} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  expect(screen.getByText(/Showing 10 of 30 source objects/)).toBeVisible()
  expect(screen.getByText('Page 1 of 2')).toBeVisible()
  expect(screen.getAllByRole('button', { name: /Unreadable/ })).toHaveLength(8)
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.getAllByRole('button', { name: /Unreadable/ })).toHaveLength(2)
  fireEvent.change(screen.getByLabelText('Search by IFC GlobalId'), { target: { value: sample[9]!.sourceId.toUpperCase() } })
  expect(screen.getByText('No objects in this report match your filters.')).toBeVisible()
})

it('keeps older completed reports readable without object details', () => {
  render(<ImportReport report={importReportSchema.parse(summary)} />)
  expect(screen.getByText(summary.summary)).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Inspect IFC objects' })).toBeNull()
})

it('shows field-level comparisons without treating conversion as a fidelity claim', () => {
  const fieldChecks = [
    { label: 'Wall thickness', sourceField: "Short side of the IFC wall's rectangular profile", outcome: 'changed', sourceValue: { kind: 'length', unit: 'mm', value: 200.04 }, branchValue: { kind: 'length', unit: 'mm', value: 200 } },
    { label: 'External', sourceField: 'Pset_WallCommon.IsExternal', outcome: 'preserved', sourceValue: { kind: 'boolean', value: false }, branchValue: { kind: 'boolean', value: false } },
    { label: 'Load bearing', sourceField: 'Pset_WallCommon.LoadBearing', outcome: 'unread', sourceValue: null, branchValue: null },
  ]
  render(<MutinyThemeProvider><ImportReport report={importReportSchema.parse({ ...summary, objectEvidence: { rows: [{ ...rows[0], fieldChecks }], total: 1 } })} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: `${rows[0].sourceId} Converted` }))
  expect(screen.getByRole('table', { name: 'Fields checked at import' })).toBeVisible()
  expect(screen.getByText(/^200[.,]04 mm$/)).toBeVisible()
  expect(screen.getByText('200 mm')).toBeVisible()
  expect(screen.getByText('Changed')).toBeVisible()
  expect(screen.getAllByText('No')).toHaveLength(2)
  expect(screen.getByText('Preserved')).toBeVisible()
  expect(screen.getByText('Unread')).toBeVisible()
  expect(screen.getByText('Not read')).toBeVisible()
  expect(screen.getByText('Not stored')).toBeVisible()
  expect(screen.getByText(/Only the fields listed here were checked/)).toBeVisible()
})

it.each(['light', 'dark'] as const)('requires separate confirmation and shows a saved receipt only after the %s request returns', async (colorScheme) => {
  const repairPreview = { kind: 'wall-base', branchModelId: 'site~proposal', revision: 3, unit: 'mm', currentElevation: 0, sourceElevation: 150, offsetAboveLevel: 150 }
  const report = importReportSchema.parse({ ...summary, objectEvidence: { rows: [{ ...rows[0], repairPreview }], total: 1 } })
  let finish: (revision: number) => void = () => undefined
  const onRepair = jest.fn(() => new Promise<number>((resolve) => { finish = resolve }))
  render(<MutinyThemeProvider colorScheme={colorScheme}><ImportReport repairBranchId="proposal" report={report} onRepair={onRepair} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: rows[0].sourceId + ' Converted' }))
  expect(screen.queryByRole('button', { name: /Apply reviewed repair/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Preview restoring the wall base' }))
  expect(onRepair).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Apply reviewed repair to this branch' }))
  expect(onRepair).toHaveBeenCalledTimes(1)
  expect(onRepair).toHaveBeenCalledWith(rows[0].elementId, repairPreview)
  expect(screen.getByRole('button', { name: /Saving the wall repair/ })).toBeDisabled()
  expect(screen.queryByText(/Saved one wall-base repair/)).toBeNull()
  finish(4)
  expect(await screen.findByText(/Saved one wall-base repair on this proposal at Rev 4/)).toBeVisible()
  expect(screen.queryByRole('button', { name: /Apply reviewed repair/ })).toBeNull()
})

it('does not present a stale repair failure as saved', async () => {
  const repairPreview = { kind: 'wall-base', branchModelId: 'site~proposal', revision: 3, unit: 'mm', currentElevation: 0, sourceElevation: 150, offsetAboveLevel: 150 }
  const report = importReportSchema.parse({ ...summary, objectEvidence: { rows: [{ ...rows[0], repairPreview }], total: 1 } })
  const onRepair = jest.fn(async () => { throw new Error('The proposal changed. Nothing changed in this repair.') })
  render(<MutinyThemeProvider><ImportReport repairBranchId="proposal" report={report} onRepair={onRepair} /></MutinyThemeProvider>)
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: rows[0].sourceId + ' Converted' }))
  fireEvent.click(screen.getByRole('button', { name: 'Preview restoring the wall base' }))
  fireEvent.click(screen.getByRole('button', { name: 'Apply reviewed repair to this branch' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('The proposal changed.')
  expect(screen.queryByText(/Saved one wall-base repair/)).toBeNull()
})

it.each(['light', 'dark'] as const)('uses the dedicated slab host only after approval in %s', async (colorScheme) => {
  const repairPreview = { kind: 'slab-top', branchModelId: 'site~proposal', revision: 3, unit: 'mm', currentElevation: 0, sourceElevation: 400, offsetAboveLevel: 400 }
  const report = importReportSchema.parse({ ...summary, objectEvidence: { rows: [{ ...rows[0], entity: 'IfcSlab', repairPreview }], total: 1 } })
  const onRepair = jest.fn(async () => 4)
  const onRepairSlab = jest.fn(async () => 4)
  const view = (withSlabHost: boolean) => <MutinyThemeProvider colorScheme={colorScheme}>
    <ImportReport repairBranchId="proposal" report={report} onRepair={onRepair} onRepairSlab={withSlabHost ? onRepairSlab : undefined} />
  </MutinyThemeProvider>
  const { rerender } = render(view(false))
  fireEvent.click(screen.getByRole('button', { name: 'Inspect IFC objects' }))
  fireEvent.click(screen.getByRole('button', { name: rows[0].sourceId + ' Converted' }))
  fireEvent.click(screen.getByRole('button', { name: 'Preview restoring the slab top' }))
  expect(screen.getByText('Top in proposal at Rev 3')).toBeVisible()
  expect(screen.getByText('Top measured in linked IFC')).toBeVisible()
  expect(screen.queryByRole('button', { name: /Apply reviewed repair/ })).toBeNull()
  rerender(view(true))
  expect(onRepairSlab).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Apply reviewed repair to this branch' }))
  expect(onRepairSlab).toHaveBeenCalledWith(rows[0].elementId, repairPreview)
  expect(onRepair).not.toHaveBeenCalled()
  expect(await screen.findByText(/Saved one slab-top repair on this proposal at Rev 4/)).toBeVisible()
})
