import { useCallback, useEffect, useMemo, useState } from 'react'
import { parseBranchModelId } from '@permitzip/bim-kernel'
import { readReviewProgressNamespace, type EditorPreferences, type EditorPreferenceState, type EditorPreferenceValue } from '@permitzip/bim-editor-host'

type Field = 'marker' | 'actioned'
type Entry = { readonly marker?: EditorPreferenceValue; readonly href?: string }
const ownHref = (href: unknown): string | undefined => typeof href === 'string' && /^\/m\/[a-z0-9-]+\?/.test(href) ? href : undefined

/** Persist only this person's own model and explicitly admitted named copy. The server independently checks every request. */
export function hostedReviewPreferences(fallback: EditorPreferences, input: { readonly userId: string; readonly modelId: string; readonly providerId: string }): EditorPreferences {
  const url = `/api/hosted/models/${encodeURIComponent(input.modelId)}/review-checkpoint`
  const toUrl = (scope: string, field: Field) => `${url}?${new URLSearchParams({ scope, kind: field === 'marker' ? 'reviewed' : 'actioned' })}`
  return {
    usePreferences<T extends Record<string, EditorPreferenceValue | undefined>>(key: string, defaults: T): EditorPreferenceState<T> {
      const local = fallback.usePreferences(key, defaults)
      const parsed = readReviewProgressNamespace(key)
      const scope = parsed && parsed.userId === input.userId && parsed.providerId === input.providerId && parsed.projectId === input.modelId &&
        (parsed.modelId === input.modelId || parseBranchModelId(parsed.modelId)?.baseModelId === input.modelId) ? parsed.modelId : null
      const [remote, setRemote] = useState<{ readonly scope: string; readonly entries?: Readonly<Record<Field, Entry>>; readonly unavailable?: boolean } | null>(null)
      useEffect(() => {
        if (!scope) return
        const request = new AbortController()
        const read = async (field: Field) => {
          const response = await fetch(toUrl(scope, field), { signal: request.signal, credentials: 'same-origin', cache: 'no-store' })
          if (!response.ok) throw new Error('Review checkpoint unavailable')
          return await response.json() as Entry
        }
        void Promise.all([read('marker'), read('actioned')]).then(([marker, actioned]) => {
          if (!request.signal.aborted) setRemote({ scope, entries: { marker, actioned } })
        }).catch(() => { if (!request.signal.aborted) setRemote({ scope, unavailable: true }) })
        return () => request.abort()
      }, [scope])
      const save = useCallback(async <K extends keyof T & string>(field: K, value: T[K]) => {
        if (!scope || (field !== 'marker' && field !== 'actioned')) throw new Error('Choose a reviewed or actioned marker for this exact model or copy.')
        const response = await fetch(toUrl(scope, field), {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
        })
        if (!response.ok) throw new Error('The review checkpoint could not be saved for this exact version. Refresh and try again.')
        const result = await response.json() as Entry
        setRemote((shown) => shown?.scope === scope && shown.entries ? { ...shown, entries: { ...shown.entries, [field]: result } } : shown)
      }, [scope])
      return useMemo(() => {
        if (!scope) return local
        const active = remote?.scope === scope ? remote : null
        return { values: { ...defaults, marker: active?.entries?.marker.marker ?? null, actioned: active?.entries?.actioned.marker ?? null,
          markerHref: ownHref(active?.entries?.marker.href), actionedHref: ownHref(active?.entries?.actioned.href) },
          loaded: active?.entries !== undefined || active?.unavailable === true, readUnavailable: active?.unavailable, set: save }
      }, [defaults, local, remote, save, scope])
    },
  }
}
