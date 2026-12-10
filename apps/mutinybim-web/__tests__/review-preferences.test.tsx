/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { reviewProgressNamespace, type EditorPreferenceValue } from '@permitzip/bim-editor-host'
import { memoryPreferences } from '@permitzip/bim-editor/host/local'
import { hostedReviewPreferences } from '../client/review-preferences'

const originalFetch = globalThis.fetch
const defaults: { readonly marker: EditorPreferenceValue } = { marker: null }
afterEach(() => { globalThis.fetch = originalFetch })

it('loads reviewed and actioned checkpoints only for this account and the exact hosted Main or copy', async () => {
  const marker = { versionId: 'v1', revision: 1 }
  const newer = { versionId: 'v2', revision: 2 }
  const branch = { versionId: 'vb', revision: 1 }
  const reads = jest.fn(async (url: string, init?: RequestInit) => {
    const parsed = new URL(url, 'https://test.example');
    const scope = parsed.searchParams.get('scope');
    const kind = parsed.searchParams.get('kind');
    return { ok: true, json: async () => ({ marker: init?.method === 'POST' ? newer : kind === 'actioned' ? null : scope === 'main-model' ? marker : branch }) } as Response
  })
  globalThis.fetch = reads as typeof fetch
  const input = { userId: 'reviewer', modelId: 'main-model', providerId: 'host' }
  const store = hostedReviewPreferences(memoryPreferences(), input)
  const fields: { readonly marker: EditorPreferenceValue; readonly actioned: EditorPreferenceValue } = { marker: null, actioned: null }
  function Scope({ modelId, userId = input.userId }: { readonly modelId: string; readonly userId?: string }) {
    const key = reviewProgressNamespace(input.providerId, userId, input.modelId, modelId)
    const state = store.usePreferences(key, fields)
    return <>
      <p data-testid="reviewed">{state.loaded ? JSON.stringify(state.values.marker) : 'Loading'}</p>
      <p data-testid="actioned">{state.loaded ? JSON.stringify(state.values.actioned) : 'Loading'}</p>
      <button onClick={() => void state.set('actioned', newer)}>Set actioned marker</button>
    </>
  }
  const view = render(<Scope modelId={input.modelId} />)
  await waitFor(() => expect(screen.getByTestId('reviewed').textContent).toBe(JSON.stringify(marker)))
  expect(reads).toHaveBeenNthCalledWith(1, '/api/hosted/models/main-model/review-checkpoint?scope=main-model&kind=reviewed',
    expect.objectContaining({ credentials: 'same-origin', cache: 'no-store' }))
  fireEvent.click(screen.getByRole('button', { name: 'Set actioned marker' }))
  await waitFor(() => expect(screen.getByTestId('actioned').textContent).toBe(JSON.stringify(newer)))
  expect(reads).toHaveBeenNthCalledWith(3, '/api/hosted/models/main-model/review-checkpoint?scope=main-model&kind=actioned',
    expect.objectContaining({ method: 'POST', body: JSON.stringify(newer) }))
  expect(screen.getByTestId('reviewed').textContent).toBe(JSON.stringify(marker))
  view.rerender(<Scope modelId="main-model~branch" />)
  await waitFor(() => expect(screen.getByTestId('reviewed').textContent).toBe(JSON.stringify(branch)))
  expect(screen.getByTestId('actioned').textContent).toBe('null')
  view.rerender(<Scope modelId="other-model~branch" />)
  expect(screen.getByTestId('reviewed').textContent).toBe('null')
  view.rerender(<Scope modelId={input.modelId} userId="other-reviewer" />)
  expect(screen.getByTestId('reviewed').textContent).toBe('null')
  expect(reads).toHaveBeenCalledTimes(5)
})

it('distinguishes a refused account lookup from an unset marker', async () => {
  globalThis.fetch = jest.fn(async () => ({ ok: false, status: 404 }) as Response)
  const store = hostedReviewPreferences(memoryPreferences(), { userId: 'reviewer', modelId: 'main-model', providerId: 'host' })
  function Scope() {
    const state = store.usePreferences(reviewProgressNamespace('host', 'reviewer', 'main-model', 'main-model'), defaults)
    return <p>{!state.loaded ? 'Loading' : state.readUnavailable ? 'Unavailable' : 'Unset'}</p>
  }
  render(<Scope />)
  expect(await screen.findByText('Unavailable')).toBeInTheDocument()
  expect(screen.queryByText('Unset')).toBeNull()
})
