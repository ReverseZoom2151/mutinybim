// SPDX-License-Identifier: Apache-2.0
import type { ConnectionStatus, SaveState } from '@permitzip/bim-sync'
import { statusBadge, type ConnectionProblem } from '../operator-messages'

/**
 * Why the editor is busy, in the order a screen check sees them: the first
 * that applies is the reason it reports.
 */
export const EDITOR_BUSY_REASONS = ['loading-model', 'connecting', 'saving', 'loading-sheet', 'drawing', 'opening-panel', 'loading-3d', 'fonts'] as const
export type EditorBusyReason = (typeof EDITOR_BUSY_REASONS)[number]

export type EditorIdle = { readonly idle: true; readonly reason: null } | { readonly idle: false; readonly reason: EditorBusyReason }

/** What the editor already knows about the work it has in hand. Every field is read, never changed. */
export interface EditorIdleSignals {
  /** The open-the-model step still running ("Opening the model…"), or empty once the model is shown. */
  readonly modelPhase: string
  /** The model failed to open. The error page is what there is to see, so nothing is still on its way. */
  readonly loadFailed: boolean
  /** The live line to the model server, or `read_only` when there is none. */
  readonly connection: ConnectionStatus | 'read_only'
  /** The save chip can show reconnection or verification even with no edits queued. */
  readonly problem: ConnectionProblem | null
  readonly editPaused: string | null
  /** Where this person's edits stand on the model server. */
  readonly save: SaveState
  /** A saved tab or a link is waiting for the model index while the renderer already shows 3D. */
  readonly initialRestore: 'sheet' | 'view' | null
  /** The open sheet, or the open plan or section, is still cutting its views. */
  readonly drawingViewsLoading: boolean
  /** What is open: the drawing reason reads "loading-sheet" for a sheet and "drawing" for a single view. */
  readonly openKind: 'sheet' | 'view' | 'other'
  /** Linked models still loading into the 3D view. */
  readonly referencesLoading: boolean
  /** The page's fonts are still loading, so text may still move. */
  readonly fontsLoading: boolean
  /** Reasons that parts of the editor report while they are mounted, such as a panel still loading its code. */
  readonly marks: ReadonlySet<EditorBusyReason>
}

/**
 * One readiness value for the whole editor. It is idle only when nothing it
 * knows of is still on its way: the model is open, the line is up, every edit
 * is saved, the open drawing is cut, no panel is loading, linked models are in
 * and fonts are ready. It reads state only; it changes nothing.
 */
export function editorIdle(s: EditorIdleSignals): EditorIdle {
  const busy = (reason: EditorBusyReason): EditorIdle => ({ idle: false, reason })
  if (s.loadFailed) return { idle: true, reason: null }
  if (s.modelPhase) return busy('loading-model')
  if (s.connection === 'connecting' || s.connection === 'catching_up' || s.connection === 'offline' || s.connection === 'denied') return busy('connecting')
  if (s.connection === 'degraded' || s.save.pending > 0 || s.save.retrying > 0 || s.save.unconfirmed) return busy('saving')
  const { tone } = statusBadge(s.connection, s.save, s.problem, s.editPaused)
  if (tone === 'busy' || tone === 'warn') return busy('connecting')
  if (s.initialRestore) return busy(s.initialRestore === 'sheet' ? 'loading-sheet' : 'drawing')
  if (s.drawingViewsLoading) return busy(s.openKind === 'sheet' ? 'loading-sheet' : 'drawing')
  for (const reason of EDITOR_BUSY_REASONS) if (s.marks.has(reason)) return busy(reason)
  if (s.referencesLoading) return busy('loading-3d')
  if (s.fontsLoading) return busy('fonts')
  return { idle: true, reason: null }
}

/**
 * The attributes the editor root carries. A screen driver waits for
 * `data-mutiny-idle="true"`; while it is "false", `data-mutiny-busy` names why.
 * They are page state only: nothing reads them back.
 */
export function editorIdleAttributes(state: EditorIdle): { 'data-mutiny-idle': 'true' | 'false'; 'data-mutiny-busy'?: EditorBusyReason } {
  return state.idle ? { 'data-mutiny-idle': 'true' } : { 'data-mutiny-idle': 'false', 'data-mutiny-busy': state.reason }
}
