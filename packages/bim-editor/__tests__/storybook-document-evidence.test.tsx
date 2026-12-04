/** @jest-environment jsdom */
import { fireEvent, render, screen, within } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, sha256HexOf, type DeterminationElement, type DocumentEvidenceAnchor } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { ProvenanceStorybook } from '../src/editor/checklist/ProvenanceStorybook'

const pdf: DocumentEvidenceAnchor = { assetRef: 'synthetic-plan.pdf', digest: `sha256:${'a'.repeat(64)}`, reading: 'direct', locator: { kind: 'pdf_page', page: 2 } }
const cell: DocumentEvidenceAnchor = { assetRef: 'synthetic-book', digest: `sha256:${'b'.repeat(64)}`, reading: 'direct', locator: { kind: 'worksheet_cells', sheet: 'Clearances', range: 'B2' } }
function specimen(key: string, value: number, inputs: DeterminationElement['determination']['inputs'], status: string): DeterminationElement {
  return { id: asElementId(key), kind: 'determination', authoredRev: {}, version: 1, determination: {
    subject: { kind: 'model' }, key: 'demo.clearance', title: key, value, unit: 'mm', inputs, reasoning: 'Synthetic evidence',
    decidedBy: 'Synthetic reviewer', status, confidence: 'medium',
  } }
}

it.each(['light', 'dark'] as const)('shows exact competing sources and separates the unchecked OCR draft in %s', (scheme) => {
  const decided = specimen('Decided clearance', 950, [{ key: 'drawing', value: 950, unit: 'mm', evidence: pdf }, { key: 'schedule', value: 900, unit: 'mm', evidence: cell }], 'recorded')
  const draft = specimen('OCR draft', 905, [{ key: 'scan', value: 905, unit: 'mm', evidence: { ...pdf, reading: 'ocr_pending' } }], 'draft')
  render(<MutinyThemeProvider colorScheme={scheme}><ProvenanceStorybook model={{ modelId: 'evidence', revision: asRevision(2), elements: { [decided.id]: decided, [draft.id]: draft }, connections: [], settings: DEFAULT_SETTINGS }} /></MutinyThemeProvider>)
  expect(screen.getByTestId('provenance-storybook').closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(scheme)
  const item = within(screen.getByTestId('storybook-entry-Decided clearance'))
  expect(item.getByText('drawing · 950 mm')).toBeVisible()
  expect(item.getByText('schedule · 900 mm')).toBeVisible()
  expect(item.getByText('synthetic-plan.pdf · Page 2')).toBeVisible()
  expect(item.getByText('synthetic-book · Clearances!B2')).toBeVisible()
  expect(item.getByText(cell.digest)).toBeVisible()
  fireEvent.click(screen.getByTestId('storybook-filter-pending-evidence'))
  expect(screen.queryByTestId('storybook-entry-Decided clearance')).toBeNull()
  expect(screen.getByTestId('storybook-status-OCR draft')).toHaveTextContent('Draft')
  expect(screen.getByText('scan · 905 mm')).toBeVisible()
})

it.each(['light', 'dark'] as const)('opens a single physically read local cell, retaining revision and disagreement in %s', async (scheme) => {
  const csv = new TextEncoder().encode('Subject,Value,Other\r\nClearance,900,UNSELECTED CELL\r\n')
  const crop = { ...pdf, claimGroup: 'clearance', revisionLabel: 'R02' }
  const copied = { ...cell, digest: `sha256:${sha256HexOf(csv)}`, claimGroup: 'clearance', revisionLabel: 'Issued 01' }
  const earlier = specimen('Prior', 800, [{ key: 'old', value: 800, unit: 'mm', evidence: { ...crop, revisionLabel: 'R01', digest: `sha256:${'c'.repeat(64)}` } }], 'superseded')
  const current = specimen('Sources disagree', 950, [{ key: 'drawing', value: 950, unit: 'mm', evidence: crop }, { key: 'schedule', value: 900, unit: 'mm', evidence: copied }], 'recorded')
  const draft = specimen('Proposed OCR', 905, [{ key: 'scan', value: 905, unit: 'mm', evidence: { ...crop, reading: 'ocr_pending' } }], 'draft')
  const model = { modelId: 'evidence', revision: asRevision(2), elements: { [earlier.id]: earlier, [current.id]: current, [draft.id]: draft }, connections: [], settings: DEFAULT_SETTINGS }
  const before = JSON.stringify(model)
  render(<MutinyThemeProvider colorScheme={scheme}><ProvenanceStorybook model={model} /></MutinyThemeProvider>)
  expect(screen.getAllByText('Recorded claims disagree')).toHaveLength(2)
  expect(screen.getByText('Superseded claim')).toBeVisible()
  expect(screen.getByText('Pending claim')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Open exact source for schedule' }))
  const dialog = screen.getByRole('dialog')
  expect(dialog.closest<HTMLElement>('[data-mutiny-root]')?.dataset.mutinyScheme).toBe(scheme)
  const choose = (bytes: Uint8Array) => fireEvent.change(within(dialog).getByLabelText('Exact local source'), {
    target: { files: [{ name: 'same-name-or-renamed.csv', size: bytes.length, arrayBuffer: async () => new Uint8Array(bytes).buffer }] },
  })
  choose(new TextEncoder().encode('different bytes'))
  expect(await within(dialog).findByRole('alert')).toHaveTextContent('exact bytes')
  expect(within(dialog).queryByRole('table')).not.toBeInTheDocument()
  choose(csv)
  const selected = await within(dialog).findByRole('table', { name: 'Only the cited cells' })
  expect(selected).toHaveTextContent('B2')
  expect(selected).toHaveTextContent('900')
  expect(dialog).not.toHaveTextContent('UNSELECTED CELL')
  expect(dialog).toHaveTextContent('This does not accept a claim')
  fireEvent.click(within(dialog).getByRole('button', { name: 'Close source' }))
  expect(screen.getByText('Exact source opened locally')).toBeVisible()
  expect(screen.getAllByText('Recorded claims disagree')).toHaveLength(2)
  expect(JSON.stringify(model)).toBe(before)
})
