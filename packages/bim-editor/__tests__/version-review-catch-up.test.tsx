/** @jest-environment jsdom */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { SavedVersion } from '@permitzip/bim-kernel'
import type { BranchRequest, BranchServerMessage } from '@permitzip/bim-sync'
import { MutinyThemeProvider, mutinyDarkTheme, mutinyDefaultTheme, useMutinyPortalContainer } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost, memoryPreferences } from '../src/host/local'
import { versionEntries } from '../src/contracts/building-model/branch-versions'
import { ModelStore } from '../src/editor/model-store'
import { VersionsDialog } from '../src/editor/versions/VersionsDialog'
import { PortalContainerProvider } from '../src/ui/overlay-boundary'

// The sibling change-classification panel belongs to an optional host service.
jest.mock('../src/editor/versions/ChangeKind', () => ({ useChangeKindSlot: () => () => null }))

function SharedOverlays({ children }: { readonly children: ReactNode }) {
  const root = useMutinyPortalContainer()
  return <PortalContainerProvider container={root}>{children}</PortalContainerProvider>
}

const modelId = 'example-model'
const projectId = 'example-project'
const saved = (revision: number, model = modelId): SavedVersion => ({
  versionId: `version-${revision}`, modelId: model, revision, name: `Checkpoint ${revision}`, savedBy: 'designer', savedAt: '2026-01-01T00:00:00Z',
})

function fixture() {
  const preferences = memoryPreferences()
  const store = new ModelStore()
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const refresh = jest.fn()
  const changed = jest.fn()
  let liveVersions = [saved(10)]
  let stillCurrent = true
  const request = jest.fn(async (_query: BranchRequest): Promise<BranchServerMessage> => ({
    type: 'versions', requestId: 'reviewer-test', head: 20, versions: liveVersions,
  }))
  const channel = { request, branchesAvailable: () => true, branch: () => null }
  const scene = ({ user = 'reviewer-a', colorScheme = 'light', histories = liveVersions, currentModel = modelId,
    project = projectId, stale = false, authenticated = true, accountMain, allowNamedCopies = false, target }: {
      user?: string; colorScheme?: 'light' | 'dark'; histories?: readonly SavedVersion[]; currentModel?: string; project?: string; stale?: boolean; authenticated?: boolean
      accountMain?: string; allowNamedCopies?: boolean; target?: { readonly versionId: string; readonly revision: number }
    } = {}) => (
    <EditorHostProvider host={{
      ...host, preferences, identity: { userId: user, displayName: 'Reviewer' },
      capabilities: { ...host.capabilities, ...(authenticated ? accountMain
        ? { reviewerProgress: 'account' as const, accountReviewModelId: accountMain, accountCopyReviewProgress: allowNamedCopies } : { reviewerProgress: 'tab' as const } : {}) },
    }}>
      <MutinyThemeProvider colorScheme={colorScheme}><SharedOverlays>
        <VersionsDialog
          modelId={currentModel} projectId={project} channel={channel} store={store} onOpenChange={changed}
          state={{ status: 'ready', entries: versionEntries({
            head: 20, saved: histories, issued: [{ issueId: 'issue-20', name: 'Issued drawing', modelRevision: 20, issuedAt: '2026-01-01T00:00:00Z' }],
          }), issuedError: null, savedListStale: stale }}
          cantEditReason="This reviewer can view the model only." onRetry={refresh} onSaveVersion={changed} onNewBranchFrom={changed}
          reviewTarget={target}
          reviewChannelIsCurrent={(askedChannel, askedModel) => stillCurrent && askedChannel === channel && askedModel === currentModel}
        />
      </SharedOverlays></MutinyThemeProvider>
    </EditorHostProvider>
  )
  return {
    scene, request, changed, refresh,
    update: (...versions: SavedVersion[]) => { liveVersions = versions },
    disconnect: () => { stillCurrent = false },
  }
}

test.each(['light', 'dark'] as const)('private catch-up stays separate for two reviewers, in %s mode', async (colorScheme) => {
  const { scene, changed, request, update } = fixture()
  const { rerender } = render(scene({ colorScheme }))
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  const themeRoot = screen.getByRole('region', { name: 'Your version catch-up' }).closest<HTMLElement>('[data-mutiny-root]')
  expect(themeRoot?.dataset.mutinyScheme).toBe(colorScheme)
  expect(themeRoot?.style.getPropertyValue('--mutiny-surface')).toBe((colorScheme === 'dark' ? mutinyDarkTheme : mutinyDefaultTheme).colors.surface)
  expect(panel().getByRole('status')).toHaveTextContent('No saved version marked reviewed yet.')
  expect(panel().getByText(/lost on reload/)).toBeVisible()
  expect(request).not.toHaveBeenCalled()
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 10 reviewed' }))
  await panel().findByText('Reviewed through revision 10 · Checkpoint 10')
  expect(request.mock.calls).toEqual([[{ type: 'version_list' }]])

  update(saved(10), saved(12), saved(14), saved(17, 'another-model'))
  rerender(scene({ colorScheme }))
  expect(panel().getByRole('status')).toHaveTextContent('2 newer saved revisions.')
  fireEvent.click(panel().getByRole('button', { name: 'Go to first newer version' }))
  expect(document.activeElement).toHaveTextContent('Checkpoint 12')
  fireEvent.click(panel().getByRole('button', { name: 'Go to reviewed checkpoint' }))
  expect(document.activeElement).toHaveTextContent('Checkpoint 10')
  expect(request).toHaveBeenCalledTimes(1)
  expect(changed).not.toHaveBeenCalled()

  rerender(scene({ user: 'reviewer-b', colorScheme }))
  expect(panel().getByRole('status')).toHaveTextContent('No saved version marked reviewed yet.')
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 14 reviewed' }))
  await panel().findByText('Reviewed through revision 14 · Checkpoint 14')
  rerender(scene({ colorScheme }))
  expect(panel().getByRole('status')).toHaveTextContent('Reviewed through revision 10')

  rerender(scene({ colorScheme, project: 'another-project' }))
  expect(panel().getByRole('status')).toHaveTextContent('No saved version marked reviewed yet.')
  rerender(scene({ colorScheme, currentModel: 'another-model' }))
  expect(panel().getByRole('status')).toHaveTextContent('No saved version marked reviewed yet.')
})

test('a removed marker or cached version list does not invent a catch-up count', async () => {
  const { scene, update, disconnect, request } = fixture()
  const { rerender } = render(scene())
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 10 reviewed' }))
  await panel().findByText('Reviewed through revision 10 · Checkpoint 10')
  update(saved(12))
  rerender(scene())
  expect(panel().getByRole('status')).toHaveTextContent("Your marked saved version isn't available.")
  expect(panel().queryByRole('button', { name: /Go to first/ })).toBeNull()
  expect(panel().queryByRole('button', { name: 'Go to reviewed checkpoint' })).toBeNull()
  rerender(scene({ stale: true }))
  expect(panel().getByRole('status')).toHaveTextContent('Saved versions are not current.')
  expect(panel().queryByRole('button', { name: /Mark revision/ })).toBeNull()
  disconnect()
  rerender(scene())
  expect(panel().getByRole('status')).toHaveTextContent('Saved versions are not current.')
  expect(request).toHaveBeenCalledTimes(1)
})

test('only the configured Main model uses account progress and other scopes remain separate and tab-only', async () => {
  const { scene, update } = fixture()
  const { rerender } = render(scene({ accountMain: modelId }))
  const panel = () => within(screen.getByRole('region', { name: 'Your version catch-up' }))
  expect(panel().getByText(/Only your account sees this marker/)).toBeVisible()
  fireEvent.click(panel().getByRole('button', { name: 'Mark revision 10 reviewed' }))
  await panel().findByText('Reviewed through revision 10 · Checkpoint 10')
  const branch = 'test-branch'
  update(saved(5, branch))
  rerender(scene({ accountMain: modelId, currentModel: branch }))
  expect(panel().getByText(/lost on reload/)).toBeVisible()
  expect(panel().getByText('No saved version marked reviewed yet.')).toBeVisible()
  expect(panel().queryByRole('button', { name: 'Go to reviewed checkpoint' })).toBeNull()
})

test('a checkpoint superseded before clicking is not marked, and anonymous hosts never offer the control', async () => {
  const { scene, update, request } = fixture()
  const { rerender } = render(scene({ authenticated: false, user: 'local-user' }))
  expect(screen.queryByRole('region', { name: 'Your version catch-up' })).toBeNull()
  expect(request).not.toHaveBeenCalled()
  rerender(scene())
  update(saved(10), saved(14))
  fireEvent.click(screen.getByRole('button', { name: 'Mark revision 10 reviewed' }))
  await screen.findByText('The saved versions changed. Refresh the list before marking one reviewed.')
  expect(screen.queryByText(/Reviewed through/)).toBeNull()
})

test('a late version answer cannot mark either reviewer after the person changes', async () => {
  const { scene, request } = fixture()
  let answer: ((value: BranchServerMessage) => void) | undefined
  request.mockImplementationOnce(() => new Promise<BranchServerMessage>((resolve) => { answer = resolve }))
  const { rerender } = render(scene())
  fireEvent.click(screen.getByRole('button', { name: 'Mark revision 10 reviewed' }))
  rerender(scene({ user: 'reviewer-b' }))
  await act(async () => { answer?.({ type: 'versions', requestId: 'earlier-reviewer', head: 10, versions: [saved(10)] }) })
  expect(screen.queryByText(/Reviewed through/)).toBeNull()
  rerender(scene())
  expect(screen.queryByText(/Reviewed through/)).toBeNull()
})


test('an admitted named copy keeps actioned separate and follows only an exact immutable checkpoint row', async () => {
  const { scene, update } = fixture()
  const branch = `${modelId}~named`
  update(saved(5, branch), saved(10, branch))
  const config = { accountMain: modelId, allowNamedCopies: true, currentModel: branch }
  const { rerender } = render(scene({ ...config, target: { versionId: 'version-5', revision: 5 } }))
  await waitFor(() => expect(document.activeElement).toHaveTextContent('Checkpoint 5'))
  fireEvent.click(screen.getByRole('button', { name: 'Mark revision 10 actioned' }))
  expect(await screen.findByText('Actioned through revision 10')).toBeVisible()
  expect(screen.getByText('No saved version marked reviewed yet.')).toBeVisible()
  rerender(scene({ ...config, target: { versionId: 'version-5', revision: 10 } }))
  expect(screen.getByText('The exact version in this checkpoint is unavailable in this copy.')).toBeVisible()
  rerender(scene({ ...config, stale: true, target: { versionId: 'version-5', revision: 10 } }))
  expect(screen.queryByText('The exact version in this checkpoint is unavailable in this copy.')).toBeNull()
})
