'use client'

import { useEffect, useId, useRef } from 'react'
import { Alert, AlertDescription } from '@permitzip/bim-ui'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../../ui/dialog'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import type { BranchChannel } from '../branches/useBranches'
import type { ModelStore } from '../model-store'
import { useChangeKindSlot } from './ChangeKind'
import type { VersionsState } from './useVersions'
import { VersionsList } from './VersionsList'
import { WallRevisionPlayback, type WallRevisionPlaybackProps } from './WallRevisionPlayback'
import { ReviewCatchUp, type ReviewCatchUpProps } from './ReviewCatchUp'

export interface VersionsDialogProps {
  readonly onOpenChange: (open: boolean) => void
  readonly projectId: string
  readonly modelId: string | null
  readonly state: VersionsState
  readonly onRetry: () => void
  readonly onSaveVersion: (name: string) => Promise<void>
  readonly cantEditReason: string | null
  readonly onNewBranchFrom: (entry: VersionEntry) => void
  readonly channel: BranchChannel | null
  readonly store: ModelStore
  readonly reviewTarget?: { readonly versionId: string; readonly revision: number };
  readonly reviewChannelIsCurrent?: ReviewCatchUpProps['isCurrent']
  readonly playback?: Omit<WallRevisionPlaybackProps, 'entries' | 'modelId' | 'channel'>
}

/** Building Model › Manage › Versions, with what kind of change each version was. */
export function VersionsDialog({ onOpenChange, projectId, modelId, state, onRetry, onSaveVersion, cantEditReason, onNewBranchFrom, channel, store, playback, reviewChannelIsCurrent, reviewTarget }: VersionsDialogProps) {
  const entries = state.status === 'ready' ? state.entries : null
  const changeKind = useChangeKindSlot({ projectId, modelId, entries, channel, model: null, store })
  const id = useId()
  const rowId = (key: string) => `${id}-${key}`
  const jumpTo = (key: string) => {
    const row = document.getElementById(rowId(key))
    row?.focus()
    row?.scrollIntoView?.({ block: 'nearest' })
  }
  const authoritative = state.status === 'ready' && !state.savedListStale && Boolean(channel && modelId && reviewChannelIsCurrent?.(channel, modelId))
  const linked = authoritative ? entries?.find((entry) => entry.kind === 'saved' && entry.version.modelId === modelId &&
    entry.version.versionId === reviewTarget?.versionId && entry.revision === reviewTarget?.revision && entry.version.revision === reviewTarget?.revision) : undefined
  const linkedRowId = linked?.kind === 'saved' ? rowId(`saved:${linked.version.versionId}`) : null
  const focused = useRef<string | null>(null)
  useEffect(() => {
    if (!linkedRowId || focused.current === linkedRowId) return
    const frame = requestAnimationFrame(() => {
      const row = document.getElementById(linkedRowId)
      if (!row) return
      focused.current = linkedRowId
      row.focus()
      row.scrollIntoView?.({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [linkedRowId])
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85dvh] max-w-2xl overflow-y-auto" data-testid="versions-dialog">
        <DialogHeader>
          <DialogTitle>Versions</DialogTitle>
          <DialogDescription>Saved versions and issued sets of this model. Start a branch from one, or say what kind of change it was.</DialogDescription>
        </DialogHeader>
        {reviewTarget && authoritative && entries && !linked && <Alert><AlertDescription>The exact version in this checkpoint is unavailable in this copy.</AlertDescription></Alert>}
        {playback && modelId && entries ? (
          <WallRevisionPlayback key={JSON.stringify([modelId, playback.wallId, playback.connected, playback.historySupported])} modelId={modelId} channel={channel} entries={entries} {...playback} />
        ) : null}
        {state.status === 'ready' && modelId && reviewChannelIsCurrent ? (
          <ReviewCatchUp projectId={projectId} modelId={modelId} entries={state.entries} channel={channel} savedListStale={state.savedListStale === true} isCurrent={reviewChannelIsCurrent} refresh={onRetry} jumpTo={jumpTo} />
        ) : null}
        <VersionsList state={state} onRetry={onRetry} cantEditReason={cantEditReason} onSaveVersion={onSaveVersion} onNewBranchFrom={onNewBranchFrom} renderExtra={changeKind} {...(reviewChannelIsCurrent ? { rowId } : {})} />
      </DialogContent>
    </Dialog>
  )
}
