'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { reviewProgressNamespace, type EditorPreferenceValue } from '@permitzip/bim-editor-host'
import type { SavedVersion } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, AlertTitle, Button, Card, Spinner } from '@permitzip/bim-ui'
import { useEditorHost } from '../../host'
import type { VersionEntry } from '../../contracts/building-model/branch-versions'
import { ask, type BranchChannel } from '../branches/useBranches'

interface Marker {
  readonly versionId: string
  readonly revision: number
}

const DEFAULTS: { readonly marker: EditorPreferenceValue; readonly actioned: EditorPreferenceValue; readonly markerHref?: string; readonly actionedHref?: string } = { marker: null, actioned: null }

function isMarker(value: unknown): value is Marker {
  if (!value || typeof value !== 'object') return false
  const { versionId, revision } = value as Partial<Marker>
  return typeof versionId === 'string' && versionId.length > 0 && typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0
}

function orderedCheckpoints<T extends SavedVersion>(versions: readonly T[], modelId: string): T[] {
  return versions.filter((version) => version.modelId === modelId && isMarker(version)).sort((a, b) => b.revision - a.revision)
}

export interface ReviewCatchUpProps {
  readonly projectId: string
  readonly modelId: string
  readonly entries: readonly VersionEntry[]
  readonly channel: BranchChannel | null
  readonly savedListStale: boolean
  readonly isCurrent: (channel: BranchChannel, modelId: string) => boolean
  readonly refresh: () => void
  readonly jumpTo: (key: string) => void
}

/** Anonymous and shared local identities never enter the preference hook. */
export function ReviewCatchUp(props: ReviewCatchUpProps) {
  const host = useEditorHost()
  const { reviewerProgress: capability, accountReviewModelId, accountCopyReviewProgress } = host.capabilities
  const scope = capability === 'account' && !accountCopyReviewProgress && accountReviewModelId && accountReviewModelId !== props.modelId ? 'tab' : capability
  if (!scope || !host.identity.userId.trim()) return null
  const namespace = reviewProgressNamespace(host.identity.provider?.id ?? 'host', host.identity.userId, props.projectId, props.modelId)
  return <PersonalReviewCatchUp key={namespace} {...props} namespace={namespace} scope={scope} />
}

function PersonalReviewCatchUp({ namespace, scope, modelId, entries, channel, savedListStale, isCurrent, refresh, jumpTo }: ReviewCatchUpProps & { readonly namespace: string; readonly scope: 'account' | 'tab' }) {
  const preferences = useEditorHost().preferences.usePreferences(namespace, DEFAULTS)
  const current = Boolean(channel && isCurrent(channel, modelId))
  const readScope = useMemo(() => ({ channel, current, savedListStale }), [channel, current, savedListStale])
  const [pending, setPending] = useState<typeof readScope | null>(null)
  const [problem, setProblem] = useState<{ readonly scope: typeof readScope; readonly message: string } | null>(null)
  const busy = pending === readScope
  const error = problem?.scope === readScope ? problem.message : null
  const request = useRef(0)
  useEffect(() => () => { request.current += 1 }, [readScope])

  const versions = useMemo(() => orderedCheckpoints(entries.flatMap((entry) => entry.kind === 'saved' && entry.revision === entry.version.revision ? [entry.version] : []), modelId), [entries, modelId])
  const latest = versions[0]
  const marker = preferences.values.marker
  const marked = isMarker(marker) ? versions.find((version) => version.versionId === marker.versionId && version.revision === marker.revision) : null
  const actionedMarker = preferences.values.actioned
  const actioned = isMarker(actionedMarker) ? versions.find((version) => version.versionId === actionedMarker.versionId && version.revision === actionedMarker.revision) : null
  const later = marked ? versions.filter((version) => version.revision > marked.revision) : []
  const firstLater = later[later.length - 1]
  const changes = new Set(later.map((version) => version.revision)).size

  async function markLatest(field: 'marker' | 'actioned') {
    if (!latest || !channel || !current || savedListStale || !preferences.loaded || preferences.readUnavailable || busy) return
    const attempt = ++request.current
    setPending(readScope)
    setProblem(null)
    try {
      // Check the same authenticated model at the moment of marking. Nothing
      // is written if the displayed checkpoint was removed or superseded.
      const read = await ask(channel, { type: 'version_list' }, 'versions')
      if (request.current !== attempt || !isCurrent(channel, modelId)) return
      const checkpoints = orderedCheckpoints(read.versions, modelId)
      const matching = checkpoints.some((version) => version.versionId === latest.versionId && version.revision === latest.revision)
      if (!matching || checkpoints[0]?.revision !== latest.revision || latest.revision > read.head) {
        setProblem({ scope: readScope, message: field === 'marker' ? 'The saved versions changed. Refresh the list before marking one reviewed.' : 'The saved versions changed. Refresh the list before marking one actioned.' })
        return
      }
      await preferences.set(field, { versionId: latest.versionId, revision: latest.revision })
    } catch (failure) {
      if (request.current === attempt && isCurrent(channel, modelId)) {
        setProblem({ scope: readScope, message: failure instanceof Error ? failure.message : "Couldn't save your review marker." })
      }
    } finally {
      if (request.current === attempt) setPending(null)
    }
  }

  return (
    <Card aria-label="Your version catch-up" className="gap-2 p-3">
      <h3 className="text-sm font-medium">Your version catch-up</h3>
      <p className="text-xs text-(--mutiny-muted)">
        {scope === 'tab' ? 'Your marker stays in this tab and is lost on reload. ' : 'Only your account sees this marker. '}
        It does not change the model or mark anything reviewed for other people.
      </p>
      {!current || savedListStale ? <p role="status" className="text-sm">Saved versions are not current. Refresh to check what changed.</p> :
        !preferences.loaded ? <p role="status" className="text-sm"><Spinner aria-hidden /> Loading your marker…</p> :
          preferences.readUnavailable ? <p role="status" className="text-sm">Your account marker could not be read. Reload the page to try again.</p> :
          <div role="status" className="text-sm">
            {marked ? <><p>Reviewed through revision {marked.revision} · {marked.name}</p><p>{changes === 0 ? 'No newer named saved revisions.' : `${changes} newer saved revision${changes === 1 ? '' : 's'}.`}</p></> :
              marker !== null ? <p>Your marked saved version isn't available. It cannot be used to count changes.</p> :
                <p>No saved version marked reviewed yet.</p>}
            {scope === 'account' ? <p>{actioned ? `Actioned through revision ${actioned.revision}` : actionedMarker != null ? 'Your actioned version is unavailable.' : 'No saved version marked actioned yet.'}</p> : null}
            {!latest ? <p>No named saved versions are available.</p> : null}
          </div>}
      {error ? <Alert><AlertTitle>Review marker not saved</AlertTitle><AlertDescription>{error}</AlertDescription></Alert> : null}
      <div className="flex flex-wrap gap-2">
        {!current || savedListStale || error ? <Button type="button" size="sm" variant="outline" onClick={refresh}>Refresh versions</Button> : null}
        {current && !savedListStale && marked ? <Button type="button" size="sm" variant="outline" onClick={() => jumpTo(`saved:${marked.versionId}`)}>Go to reviewed checkpoint</Button> : null}
        {current && !savedListStale && firstLater ? <Button type="button" size="sm" variant="outline" onClick={() => jumpTo(`saved:${firstLater.versionId}`)}>Go to first newer version</Button> : null}
        {current && !savedListStale && preferences.loaded && !preferences.readUnavailable && latest && latest.revision !== marked?.revision ? (
          <Button type="button" size="sm" disabled={busy} onClick={() => void markLatest('marker')}>
            {busy ? <Spinner aria-hidden /> : null} Mark revision {latest.revision} reviewed
          </Button>
        ) : null}
        {current && !savedListStale && scope === 'account' && preferences.loaded && !preferences.readUnavailable && latest && latest.revision !== actioned?.revision ? (
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void markLatest('actioned')}>
            Mark revision {latest.revision} actioned
          </Button>
        ) : null}
        {current && !savedListStale && marked && preferences.values.markerHref ? (
          <Button asChild size="sm" variant="ghost"><a href={preferences.values.markerHref}>Open exact reviewed version</a></Button>
        ) : null}
        {current && !savedListStale && actioned && preferences.values.actionedHref ? (
          <Button asChild size="sm" variant="ghost"><a href={preferences.values.actionedHref}>Open exact actioned version</a></Button>
        ) : null}
      </div>
    </Card>
  )
}
