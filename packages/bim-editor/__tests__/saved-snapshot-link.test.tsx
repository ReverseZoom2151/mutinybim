/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react'
import type { EditorLinks } from '@permitzip/bim-editor-host'
import type { SavedVersion } from '@permitzip/bim-kernel'
import { MutinyThemeProvider } from '@permitzip/bim-ui'
import { EditorHostProvider } from '../src/host'
import { createLocalEditorHost } from '../src/host/local'
import { versionEntries, type VersionEntry } from '../src/contracts/building-model/branch-versions'
import { VersionRow } from '../src/editor/versions/VersionRow'

const checkpoint: SavedVersion = { modelId: 'sample-workshop', versionId: 'snapshot-a', revision: 3, name: 'Ready to review', savedBy: 'owner', savedAt: '2026-01-01T00:00:00Z' }
const issued = { issueId: 'issue-1', name: 'Issued drawing', modelRevision: 4, issuedAt: '2026-01-01T00:00:00Z' }

test('only a named saved row can ask its host for an exact private snapshot setup link', () => {
  const entries = versionEntries({ head: 8, saved: [checkpoint], issued: [issued] })
  const host = createLocalEditorHost({ authorityUrl: 'ws://localhost:9000' })
  const href = '/models/sample-workshop/saved-snapshots/snapshot-a/3/share'
  const hrefFor = jest.fn((_destination: Parameters<EditorLinks['hrefFor']>[0]) => href)
  const view = (rows: readonly VersionEntry[], links: EditorLinks = { hrefFor }) => (
    <EditorHostProvider host={{ ...host, links }}>
      <MutinyThemeProvider>{rows.map((entry) => <VersionRow key={entry.key} entry={entry} />)}</MutinyThemeProvider>
    </EditorHostProvider>
  )
  const { rerender } = render(view(entries))
  const link = screen.getByRole('link', { name: 'Share saved snapshot' })
  expect(link).toHaveAttribute('href', href)
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  expect(hrefFor.mock.calls).toEqual([[{
    kind: 'saved_snapshot_share', modelRef: checkpoint.modelId, versionId: checkpoint.versionId, revision: 3,
  }]])
  rerender(view(entries, { hrefFor: () => null }))
  expect(screen.queryByRole('link', { name: 'Share saved snapshot' })).toBeNull()
})
