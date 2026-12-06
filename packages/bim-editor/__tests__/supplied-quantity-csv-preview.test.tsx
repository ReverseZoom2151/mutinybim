/** @jest-environment jsdom */
import { createHash, webcrypto } from 'node:crypto'
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import type { SuppliedQuantityCsv } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { readSuppliedQuantityCsv, SuppliedQuantityCsvPreview } from '../src/editor/schedules/SuppliedQuantityCsvPreview'

const bytes = new TextEncoder().encode('label,kind,quantity,unit\nTest window,count,3,ea\nBad area,area,25,ea\n')
const file = new File([bytes], 'synthetic.csv', { type: 'text/csv' })
Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer })

const original = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle')
beforeEach(() => Object.defineProperty(globalThis.crypto, 'subtle', { value: webcrypto.subtle, configurable: true }))
afterEach(() => {
  if (original) Object.defineProperty(globalThis.crypto, 'subtle', original)
  else Reflect.deleteProperty(globalThis.crypto, 'subtle')
})

function Subject({ onChange }: { readonly onChange?: (value: SuppliedQuantityCsv | undefined) => void } = {}) {
  const [included, setIncluded] = useState<SuppliedQuantityCsv>()
  const [candidate, setCandidate] = useState<SuppliedQuantityCsv>()
  return <SuppliedQuantityCsvPreview included={included} disabled={false} onInclude={(value) => { setIncluded(value); onChange?.(value) }} candidate={candidate} onStage={setCandidate} />
}

it.each(['light', 'dark'] as const)('checks a local CSV and lets a person opt into supplied-only evidence in %s', async (colorScheme) => {
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="csv-theme"><Subject /></MutinyThemeProvider>)
  expect(screen.getByTestId('csv-theme')).toHaveAttribute('data-mutiny-scheme', colorScheme)
  fireEvent.change(screen.getByLabelText('Choose local quantity CSV'), { target: { files: [file] } })
  expect(await screen.findByText(/Line 2 · Test window · 3 ea/)).toBeVisible()
  expect(screen.getByText(/Line 3 excluded/)).toBeVisible()
  expect(screen.getByText('Not included yet')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Include CSV evidence in snapshot' }))
  expect(screen.getByText('Included as evidence only')).toBeVisible()
  fireEvent.click(screen.getByRole('button', { name: 'Remove CSV evidence' }))
  expect(screen.getByText('Not included yet')).toBeVisible()
})

it('binds evidence to the exact local bytes and refuses a read-size mismatch', async () => {
  const staged = await readSuppliedQuantityCsv(file)
  expect(staged.source).toEqual({ name: 'synthetic.csv', digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` })
  await expect(readSuppliedQuantityCsv({ name: file.name, size: file.size + 1, arrayBuffer: () => file.arrayBuffer() })).rejects.toThrow(/changed/)
})

it.each(['light', 'dark'] as const)('lets a reviewer include exactly one typed line and visibly withholds the others in %s', async (colorScheme) => {
  const data = new TextEncoder().encode('label,kind,quantity,unit,item_id\nKeep,area,2,ft2,A\nOther,length,5,m,B\nD1,count,1,ea,D\nD2,count,1,ea,D\nBlank,count,,ea,Z\n')
  const input = new File([data], 'items.csv', { type: 'text/csv' })
  Object.defineProperty(input, 'arrayBuffer', { value: async () => data.buffer })
  const onChange = jest.fn()
  render(<MutinyThemeProvider colorScheme={colorScheme} data-testid="selection-theme"><Subject onChange={onChange} /></MutinyThemeProvider>)
  expect(screen.getByTestId('selection-theme')).toHaveAttribute('data-mutiny-scheme', colorScheme)
  fireEvent.change(screen.getByLabelText('Choose local quantity CSV'), { target: { files: [input] } })
  expect(await screen.findByText(/Line 2 · Keep · 2 ft2 · ID: A/)).toBeVisible()
  expect(screen.getAllByText(/Duplicate item ID/)).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: 'Choose individual CSV lines' }))
  const include = screen.getByRole('button', { name: 'Include selected CSV lines in snapshot' })
  expect(include).toBeDisabled()
  expect(screen.queryByRole('button', { name: 'Include line 4' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Include line 6' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Include line 2' }))
  fireEvent.click(include)
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
    source: { name: 'items.csv', digest: `sha256:${createHash('sha256').update(data).digest('hex')}` },
    selection: { notSelectedLines: [3] },
    rows: [expect.objectContaining({ line: 2, itemId: 'A', sourceUnit: 'ft2' })],
  }))
})
