/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { asElementId, prepareRegisteredPdfDuplicateDecision, type ModelState, type RegisteredPdfDuplicateInput } from '@permitzip/bim-kernel'
import { commit, threeOffices } from '../../bim-kernel/__tests__/q7-fixtures'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { RegisteredPdfDuplicateDecisionReopen } from '../src/editor/schedules/RegisteredPdfDuplicateDecisionReopen'
import { observeReferencePage } from '../src/editor/spaces/reference-pdf'

jest.mock('../src/editor/spaces/reference-pdf', () => ({ observeReferencePage: jest.fn() }))

const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:3095/sync' })
const p = (x: number, y: number) => ({ x, y })
const pageSize = p(100, 80)
const sourceA = 'sha256:' + '3'.repeat(64), sourceB = 'sha256:' + '4'.repeat(64)
const input: RegisteredPdfDuplicateInput = {
  rows: [
    { underlayId: 'pdf-a', measurementId: 'pick', observedDigest: sourceA, observedPageSize: pageSize },
    { underlayId: 'pdf-b', measurementId: 'pick', observedDigest: sourceB, observedPageSize: pageSize },
  ],
  registration: { modelAnchors: [p(500, 500), p(1000, 1000)], toleranceMm: 0.05, pages: [
    { underlayId: 'pdf-a', points: [p(5, 5), p(10, 10)] },
    { underlayId: 'pdf-b', points: [p(5, 5), p(10, 10)] },
  ] },
}

function savedPair() {
  let model = threeOffices()
  for (const [underlayId, digest] of [['pdf-a', sourceA], ['pdf-b', sourceB]] as const) {
    model = commit(model, { type: 'place_underlay', underlayId, levelId: asElementId('lvl-1'),
      source: { format: 'pdf', name: 'Synthetic plot', provider: 'local', ref: underlayId, page: 1, sourceDigest: digest } })
    model = commit(model, { type: 'calibrate_underlay', underlayId, expectedDigest: digest, modelAt: p(0, 0),
      calibration: { method: 'two_points', a: p(0, 0), b: p(20, 0), distanceMm: 2000 } })
    model = commit(model, { type: 'record_reference_measurement', underlayId, measurementId: 'pick', label: 'Pick',
      expectedDigest: digest, expectedMmPerUnit: 100, pageSize, kind: 'count', points: [p(15, 15)] })
    model = commit(model, { type: 'review_reference_measurement', underlayId, measurementId: 'pick', review: 'accepted', observedDigest: digest, note: 'Checked synthetic plot.' })
  }
  const decision = prepareRegisteredPdfDuplicateDecision(model, input, {
    scopeIds: ['finish-a', 'device-a'], outcome: 'different_scopes', reason: 'Different reviewed item roles.',
  })
  if (decision.kind !== 'recorded') throw new Error(decision.reason)
  return { model, receipt: decision.decision }
}

function openFile(value: unknown) {
  const file = new File([JSON.stringify(value)], 'decision.json', { type: 'application/json' })
  fireEvent.change(screen.getByLabelText('PDF duplicate decision file'), { target: { files: [file] } })
}

beforeEach(() => {
  jest.mocked(observeReferencePage).mockReset()
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, underlay) => ({
    underlayId: underlay.id, digest: underlay.source.sourceDigest!, pageSize,
  }))
})

it.each(['light', 'dark'] as const)('reopens exactly the authorized saved pair and hides a now-stale file in %s', async (scheme) => {
  const { model, receipt } = savedPair()
  const before = JSON.stringify(model)
  render(<MutinyThemeProvider colorScheme={scheme} data-testid="theme"><EditorHostProvider host={host}>
    <RegisteredPdfDuplicateDecisionReopen projectId="demo" modelId={model.modelId} getSavedModel={() => model} />
  </EditorHostProvider></MutinyThemeProvider>)
  expect(screen.getByTestId('theme').getAttribute('data-mutiny-scheme')).toBe(scheme)
  openFile(receipt)
  expect(await screen.findByText('Different declared scopes')).toBeTruthy()
  expect(screen.getByText('Different reviewed item roles.')).toBeTruthy()
  expect(jest.mocked(observeReferencePage).mock.calls.map((call) => call[2].id)).toEqual(['pdf-a', 'pdf-b'])
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, underlay) => ({
    underlayId: underlay.id, digest: sourceA, pageSize,
  }))
  openFile(receipt)
  expect((await screen.findByRole('alert')).textContent).toMatch(/source or exact page extent changed/)
  expect(screen.queryByText('Different reviewed item roles.')).toBeNull()
  expect(JSON.stringify(model)).toBe(before)
})

it('does not request PDF sources from a different model or display a late result after a saved switch', async () => {
  const { model, receipt } = savedPair()
  let saved: ModelState = { ...model, modelId: 'not-this-model' }
  render(<MutinyThemeProvider><EditorHostProvider host={host}>
    <RegisteredPdfDuplicateDecisionReopen projectId="demo" modelId={model.modelId} getSavedModel={() => saved} />
  </EditorHostProvider></MutinyThemeProvider>)
  openFile(receipt)
  expect((await screen.findByRole('alert')).textContent).toMatch(/this saved model/)
  expect(observeReferencePage).not.toHaveBeenCalled()
  saved = model
  let release: (() => void) | undefined
  jest.mocked(observeReferencePage).mockImplementation(async (_port, _project, underlay) => {
    if (underlay.id === 'pdf-b') await new Promise<void>((resolve) => { release = resolve })
    return { underlayId: underlay.id, digest: underlay.source.sourceDigest!, pageSize }
  })
  openFile(receipt)
  await waitFor(() => expect(release).toBeDefined())
  saved = { ...model, modelId: 'later-model' }
  release?.()
  expect((await screen.findByRole('alert')).textContent).toMatch(/changed during recheck/)
  expect(screen.queryByText('Different reviewed item roles.')).toBeNull()
})
