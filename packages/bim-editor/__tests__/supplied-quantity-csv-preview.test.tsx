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

function Subject() {
  const [included, setIncluded] = useState<SuppliedQuantityCsv>()
  const [candidate, setCandidate] = useState<SuppliedQuantityCsv>()
  return <SuppliedQuantityCsvPreview included={included} disabled={false} onInclude={setIncluded} candidate={candidate} onStage={setCandidate} />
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
