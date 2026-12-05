/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asRevision, type ModelState } from '@permitzip/bim-kernel'
import type { EditorUnderlaysPort } from '@permitzip/bim-editor-host'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, jsonAnswer } from '../src/host/local'
import { SavedQuantityReceiptPanel } from '../src/editor/schedules/SavedQuantityReceipt'
import { acknowledgedModel, changedHash, originalHash, unsavedModel } from './fixtures/saved-quantity-receipt'

const originalFetch = globalThis.fetch
const url = jest.fn((blob: Blob) => `blob:receipt-${blob.size}`)
Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: url })
Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })
beforeEach(() => {
  url.mockClear()
  globalThis.fetch = jest.fn(async () => ({ ok: true, blob: async () => new Blob(['fixture image'], { type: 'image/png' }) } as Response))
})
afterAll(() => { globalThis.fetch = originalFetch })

function show(theme: 'light' | 'dark', initial: ModelState | null = acknowledgedModel) {
  let head = initial, wrongDigest = false, changeHeadOnRead = false, wrongFile = false
  const reads = jest.fn(async ({ fileId, page }: Parameters<EditorUnderlaysPort['pageInfo']>[0]) => {
    if (changeHeadOnRead && head) { changeHeadOnRead = false; head = { ...head, revision: asRevision(head.revision + 1) } }
    if (fileId === 'unavailable') return jsonAnswer({}, 403)
    return jsonAnswer({ fileId: wrongFile ? 'another-file' : fileId, name: `${fileId}.pdf`, page, pageCount: 1, format: 'pdf',
      width: 120, height: 100, imageUrl: `/${fileId}.png`, lineworkUrl: null,
      sourceDigest: fileId === 'placed' && !wrongDigest ? originalHash : changedHash,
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
