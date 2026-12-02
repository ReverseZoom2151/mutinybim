import { useEffect, useMemo, useState } from 'react'
import type { BimElement, DrawingItem, ModelState } from '@permitzip/bim-kernel'
import { ask, type BranchChannel } from '../branches/useBranches'
import { appliedRevision, NO_REVIEW_LINES, projectRedlineChange } from './redline-review'

type Answer = {
  readonly key: string
  readonly channel: BranchChannel
  readonly before: Readonly<Record<string, BimElement | null>>
  readonly after: Readonly<Record<string, BimElement | null>>
}

/** Read only the selected accepted redline's recorded targets, never arbitrary snapshots or proposed edits. */
export function useRedlineReview(model: ModelState, sheetId: string | null, selected: DrawingItem | null, channel: BranchChannel | null) {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const at = appliedRevision(selected, model.revision)
  const ids = selected?.markup?.revision?.targetElementIds
  const uniqueIds = useMemo(() => ids?.length ? [...new Set(ids)] : [], [ids])
  const branch = channel?.branch()
  const key = sheetId && selected && at !== undefined && uniqueIds.length && (!branch || branch.modelId === model.modelId)
    ? JSON.stringify([model.modelId, sheetId, selected.id, at, uniqueIds]) : null
  useEffect(() => {
    if (!key || !channel || at === undefined) return
    let live = true
    Promise.all([
      ask(channel, { type: 'state_at', revision: at - 1, ids: uniqueIds }, 'state_at_result'),
      ask(channel, { type: 'state_at', revision: at, ids: uniqueIds }, 'state_at_result'),
    ]).then(([before, after]) => {
      if (live && before.revision === at - 1 && after.revision === at) setAnswer({ key, channel, before: before.elements, after: after.elements })
    }, () => {
      // History can be unavailable (for example after a history cut). The sheet remains usable.
      if (live) setAnswer(null)
    })
    return () => { live = false }
  }, [at, channel, key, uniqueIds])
  return useMemo(() => {
    if (!key || !sheetId || answer?.key !== key || answer.channel !== channel) return NO_REVIEW_LINES
    try {
      return projectRedlineChange(model, sheetId, uniqueIds, answer.before, answer.after)
    } catch (error) {
      console.warn('[DrawingCanvas] Could not draw historical redline geometry', error)
      return NO_REVIEW_LINES
    }
  }, [answer, channel, key, model, sheetId, uniqueIds])
}
