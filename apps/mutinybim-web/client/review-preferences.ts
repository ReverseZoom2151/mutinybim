import { useCallback, useEffect, useMemo, useState } from 'react'
import { reviewProgressNamespace, type EditorPreferences, type EditorPreferenceState, type EditorPreferenceValue } from '@permitzip/bim-editor-host'

/** The hosted app persists only Main's personal marker. All other preference namespaces use the tab store. */
export function hostedReviewPreferences(fallback: EditorPreferences, input: { readonly userId: string; readonly modelId: string; readonly providerId: string }): EditorPreferences {
  const namespace = reviewProgressNamespace(input.providerId, input.userId, input.modelId, input.modelId)
  const url = `/api/hosted/models/${encodeURIComponent(input.modelId)}/main-review-marker`
  return {
    usePreferences<T extends Record<string, EditorPreferenceValue | undefined>>(key: string, defaults: T): EditorPreferenceState<T> {
      const local = fallback.usePreferences(key, defaults)
      const enabled = key === namespace
      const [remote, setRemote] = useState<{ readonly marker: EditorPreferenceValue; readonly loaded: boolean; readonly readUnavailable?: boolean }>({ marker: null, loaded: false })
      useEffect(() => {
        if (!enabled) return
        const request = new AbortController()
        void fetch(url, { signal: request.signal, credentials: 'same-origin', cache: 'no-store' }).then(async (reply) => {
          if (!reply.ok) throw new Error('Review marker unavailable')
          const result = await reply.json() as { readonly marker?: EditorPreferenceValue }
          if (!request.signal.aborted) setRemote({ marker: result.marker ?? null, loaded: true })
        }).catch(() => { if (!request.signal.aborted) setRemote({ marker: null, loaded: true, readUnavailable: true }) })
        return () => request.abort()
      }, [enabled])
      const save = useCallback(async <K extends keyof T & string>(field: K, value: T[K]) => {
        if (field !== 'marker') throw new Error('This private preference stores only the Main review marker.')
        const reply = await fetch(url, {
          method: 'POST', credentials: 'same-origin', cache: 'no-store',
          headers: { 'content-type': 'application/json' }, body: JSON.stringify(value),
        })
        if (!reply.ok) throw new Error('The review marker could not be saved for this exact version. Refresh and try again.')
        const result = await reply.json() as { readonly marker?: EditorPreferenceValue }
        setRemote({ marker: result.marker ?? null, loaded: true })
      }, [])
      return useMemo(() => enabled ? { values: { ...defaults, marker: remote.marker }, loaded: remote.loaded, readUnavailable: remote.readUnavailable, set: save } : local,
        [defaults, enabled, local, remote, save])
    },
  }
}
