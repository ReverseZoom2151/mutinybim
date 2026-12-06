/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createHash, webcrypto } from 'node:crypto'
import { TextEncoder } from 'node:util'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asRevision, type ModelState } from '@permitzip/bim-kernel'
import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { SavedQuantityReceiptPanel } from '../src/editor/schedules/SavedQuantityReceipt'
import { acknowledgedModel, changedHash, originalHash, thirdHash, unsavedModel } from './fixtures/saved-quantity-receipt'

const originalFetch = globalThis.fetch
const subtle = Object.getOwnPropertyDescriptor(crypto, 'subtle')
const textEncoder = Object.getOwnPropertyDescriptor(globalThis, 'TextEncoder')
const url = jest.fn((blob: Blob) => `blob:receipt-${blob.size}`)
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: url })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })
beforeEach(() => {
  url.mockClear()
  globalThis.fetch = jest.fn(async () => ({ ok: true, blob: async () => new Blob(['fixture image'], { type: 'image/png' }) } as Response))
})
afterAll(() => {
  globalThis.fetch = originalFetch
  if (subtle) Object.defineProperty(crypto, 'subtle', subtle)
  else Reflect.deleteProperty(crypto, 'subtle')
  if (textEncoder) Object.defineProperty(globalThis, 'TextEncoder', textEncoder)
  else Reflect.deleteProperty(globalThis, 'TextEncoder')
})

function show(theme: 'light' | 'dark', initial: ModelState | null = acknowledgedModel, exactSecond = false) {
  let head = initial, wrongDigest = false, changeHeadOnRead = false, wrongFile = false
  let changedSecond = false
  const reads = jest.fn(async ({ fileId, page }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) => {
    if (changeHeadOnRead && head) { changeHeadOnRead = false; head = { ...head, revision: asRevision(head.revision + 1) } }
    if (fileId === 'unavailable') return jsonAnswer({}, 403)
    return jsonAnswer({ fileId: wrongFile ? 'another-file' : fileId, name: `${fileId}.pdf`, page, pageCount: 2, format: 'pdf',
      width: 120, height: 100, imageUrl: `/${fileId}.png`, lineworkUrl: null,
      sourceDigest: fileId === 'placed' && !wrongDigest ? originalHash : fileId === 'swapped' && exactSecond && !changedSecond ? thirdHash : changedHash,
    })
  })
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync', underlays: {
    pageInfo: reads, candidates: async () => jsonAnswer({ files: [] }), linework: async () => jsonAnswer({ segments: [] }),
  } })
  const fixture = () => <MutinyThemeProvider colorScheme={theme} data-testid="receipt-theme"><EditorHostProvider host={host}>
    <SavedQuantityReceiptPanel projectId="demo" modelId={unsavedModel.modelId} readConfirmed={() => head} />
  </EditorHostProvider></MutinyThemeProvider>
  const view = render(fixture())
  return {
    panel: within(screen.getByRole('region', { name: 'Saved revision quantity receipt' })), reads,
    invalidSource: () => { wrongDigest = true }, alias: () => { wrongFile = true }, advanceOnRead: () => { changeHeadOnRead = true },
    replaceSecond: () => { changedSecond = true },
    move: (next: ModelState | null) => { head = next; view.rerender(fixture()) },
  }
}

function readBlob(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const read = new FileReader()
    read.onload = () => resolve(String(read.result))
    read.onerror = reject
    read.readAsText(blob)
  })
}

it.each(['light', 'dark'] as const)('checks the confirmed revision and downloads the frozen receipt as JSON and CSV in %s', async (theme) => {
  const { panel, reads } = show(theme)
  expect(screen.getByTestId('receipt-theme').getAttribute('data-mutiny-scheme')).toBe(theme)
  fireEvent.click(panel.getByRole('button', { name: 'Prepare saved revision receipt' }))
  expect(await panel.findByText(/Saved Rev 8.*1 verified PDF quantities/)).toBeTruthy()
  expect(panel.getByText('1 pending excluded')).toBeTruthy()
  expect(panel.getByText('3 stale excluded')).toBeTruthy()
  expect(panel.getByText('2 unverified excluded')).toBeTruthy()
  expect(panel.getByText('1 omitted excluded')).toBeTruthy()
  expect(panel.getByText(/not an issued record/)).toBeTruthy()
  expect(reads.mock.calls.every(([load]) => load.fileId !== 'old-ref')).toBe(true)
  expect(url).not.toHaveBeenCalled()
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    fireEvent.click(panel.getByRole('button', { name: 'Download saved receipt (JSON)' }))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect(click.mock.contexts[0]?.download).toBe('saved-quantity-receipt-r8.json')
    const json = JSON.parse(await readBlob(url.mock.calls[0]![0]))
    expect(json).toMatchObject({
      capture: { modelId: acknowledgedModel.modelId, revision: 8, kind: 'acknowledged-saved-model' }, publication: 'local-receipt-not-issued',
      nativeQuantities: expect.arrayContaining([expect.objectContaining({ measure: 'qto.length', unit: 'm', value: 3 })]),
      acceptedPdfQuantities: [expect.objectContaining({ measurementId: 'checked', value: 2, source: expect.objectContaining({ digest: originalHash }) })],
    })
    fireEvent.click(panel.getByRole('button', { name: 'Download saved receipt (CSV)' }))
    await waitFor(() => expect(click).toHaveBeenCalledTimes(2))
    expect(click.mock.contexts[1]?.download).toBe('saved-quantity-receipt-r8.csv')
    const csv = await readBlob(url.mock.calls[1]![0])
    expect(csv).toContain(originalHash)
    expect(csv).toContain('excluded_pdf_evidence')
    expect(csv).toContain('acknowledged-saved-model,demo-receipt,8,local-receipt-not-issued')
  } finally { click.mockRestore() }
})

it.each(['light', 'dark'] as const)('freezes two selected placements as one independently checked JSON and CSV pair in %s', async (theme) => {
  Object.defineProperty(crypto, 'subtle', { value: webcrypto.subtle, configurable: true })
  Object.defineProperty(globalThis, 'TextEncoder', { value: TextEncoder, configurable: true })
  const { panel, reads, replaceSecond } = show(theme, acknowledgedModel, true)
  fireEvent.click(panel.getByRole('button', { name: 'Limit PDF evidence to selected placements' }))
  const prepare = panel.getByRole<HTMLButtonElement>('button', { name: 'Prepare saved revision receipt' })
  expect(prepare.disabled).toBe(true)
  fireEvent.click(panel.getByRole('button', { name: /Saved plan.pdf · page 1/ }))
  fireEvent.click(panel.getByRole('button', { name: /swapped.pdf · page 2/ }))
  fireEvent.click(prepare)
  expect(await panel.findByText(/Saved Rev 8.*2 verified PDF quantities/)).toBeTruthy()
  expect(reads.mock.calls.every(([load]) => load.fileId === 'placed' || load.fileId === 'swapped')).toBe(true)
  const click = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)
  try {
    const download = panel.getByRole('button', { name: 'Download JSON and CSV pair with hashes' })
    fireEvent.click(download)
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1))
    expect(click.mock.contexts[0]?.download).toBe('saved-quantity-receipt-r8-pair.json')
    const pair = JSON.parse(await readBlob(url.mock.calls[0]![0]))
    expect(pair).toMatchObject({
      schema: 'mutiny.saved-quantity-receipt-pair/1', capture: { revision: 8 }, scope: 'saved-model-takeoff-and-selected-pdf-placements',
      selectedPdfPlacements: [
        expect.objectContaining({ ref: 'placed', page: 1, digest: originalHash }),
        expect.objectContaining({ ref: 'swapped', page: 2, digest: thirdHash }),
      ],
    })
    const [json, csv] = pair.files
    for (const file of [json, csv]) {
      expect(file.sizeBytes).toBe(Buffer.byteLength(file.text, 'utf8'))
      expect(file.digest).toBe(`sha256:${createHash('sha256').update(file.text, 'utf8').digest('hex')}`)
      expect(file.text).not.toMatch(/unavailable\.pdf|preview\.pdf|Do not export|"price"|"rate"/)
    }
    expect(JSON.parse(json.text).acceptedPdfQuantities).toEqual([
      expect.objectContaining({ measurementId: 'checked', value: 2 }),
      expect.objectContaining({ measurementId: 'swapped', value: 333 }),
    ])
    expect(csv.text).toContain(thirdHash)
    expect(csv.text).toContain('selected_pdf_placement')
    replaceSecond()
    fireEvent.click(download)
    expect(await panel.findByText(/Review the refreshed exclusions before downloading/)).toBeTruthy()
    expect(click).toHaveBeenCalledTimes(1)
    expect(panel.getByText(/Saved Rev 8.*1 verified PDF quantities/)).toBeTruthy()
    expect(JSON.parse(await readBlob(url.mock.calls[0]![0]))).toEqual(pair)
  } finally { click.mockRestore() }
})

it('cannot download after the saved head or a verified source changes', async () => {
  const { panel, move, invalidSource } = show('light')
  const prepare = panel.getByRole('button', { name: 'Prepare saved revision receipt' })
  fireEvent.click(prepare)
  await panel.findByText(/Saved Rev 8.*1 verified PDF quantities/)
  const download = panel.getByRole('button', { name: 'Download saved receipt (JSON)' }) as HTMLButtonElement
  invalidSource()
  fireEvent.click(download)
  expect(await panel.findByText(/Review the refreshed exclusions before downloading/)).toBeTruthy()
  expect(panel.getByText(/Saved Rev 8.*0 verified PDF quantities/)).toBeTruthy()
  expect(url).not.toHaveBeenCalled()
  move({ ...acknowledgedModel, revision: asRevision(9) })
  expect(panel.getByText(/reviewed saved revision changed/)).toBeTruthy()
  expect(download.disabled).toBe(true)
  expect(url).not.toHaveBeenCalled()
})

it('does not prepare a mixed receipt if the acknowledged revision moves while reading sources', async () => {
  const { panel, advanceOnRead } = show('light')
  advanceOnRead()
  fireEvent.click(panel.getByRole('button', { name: 'Prepare saved revision receipt' }))
  expect(await panel.findByText(/saved model changed during verification/)).toBeTruthy()
  expect(panel.queryByRole('button', { name: 'Download saved receipt (JSON)' })).toBeNull()
  expect(url).not.toHaveBeenCalled()
})

it('does not promote a matching digest returned for a different file and does not fall back without an acknowledged snapshot', async () => {
  const { panel, alias, move } = show('dark', null)
  expect((panel.getByRole('button', { name: 'Prepare saved revision receipt' }) as HTMLButtonElement).disabled).toBe(true)
  expect(panel.getByText(/complete saved model is not available/)).toBeTruthy()
  move(acknowledgedModel)
  alias()
  fireEvent.click(panel.getByRole('button', { name: 'Prepare saved revision receipt' }))
  expect(await panel.findByText(/Saved Rev 8.*0 verified PDF quantities/)).toBeTruthy()
  expect(panel.getByText('5 unverified excluded')).toBeTruthy()
  expect(url).not.toHaveBeenCalled()
})
