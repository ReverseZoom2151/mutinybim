// SPDX-License-Identifier: Apache-2.0
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { EditorBusyReason } from './editor-idle'

const NONE: ReadonlySet<EditorBusyReason> = new Set()

/** The reasons parts of the editor report while they are mounted, counted so two panels loading at once both count. */
export class EditorBusyMarks {
  private readonly counts = new Map<EditorBusyReason, number>()
  private readonly listeners = new Set<() => void>()
  private shown: ReadonlySet<EditorBusyReason> = NONE

  /** Count `reason` until the returned function is called. */
  hold(reason: EditorBusyReason): () => void {
    this.counts.set(reason, (this.counts.get(reason) ?? 0) + 1)
    this.changed()
    let released = false
    return () => {
      if (released) return
      released = true
      const left = (this.counts.get(reason) ?? 1) - 1
      if (left > 0) this.counts.set(reason, left)
      else this.counts.delete(reason)
      this.changed()
    }
  }

  readonly current = (): ReadonlySet<EditorBusyReason> => this.shown

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private changed(): void {
    this.shown = this.counts.size === 0 ? NONE : new Set(this.counts.keys())
    for (const listener of this.listeners) listener()
  }
}

const MarksContext = createContext<EditorBusyMarks | null>(null)

export function EditorBusyMarksProvider({ marks, children }: { marks: EditorBusyMarks; children: ReactNode }) {
  return <MarksContext.Provider value={marks}>{children}</MarksContext.Provider>
}

/** The reasons currently held. */
export function useEditorBusyMarks(marks: EditorBusyMarks): ReadonlySet<EditorBusyReason> {
  return useSyncExternalStore(marks.subscribe, marks.current, () => NONE)
}

/**
 * Holds `reason` while mounted: put it in a Suspense fallback and the editor
 * reads as busy until the panel's code has arrived. It draws nothing, and
 * outside an editor it does nothing.
 */
export function EditorBusyMark({ reason }: { reason: EditorBusyReason }) {
  const marks = useContext(MarksContext)
  useEffect(() => marks?.hold(reason), [marks, reason])
  return null
}

/** Whether the page's fonts are still loading. A page without the font loading API counts as ready. */
export function useFontsLoading(): boolean {
  const fonts = typeof document === 'undefined' ? undefined : (document as Document & { fonts?: FontFaceSet }).fonts
  const [loading, setLoading] = useState(() => fonts?.status === 'loading')
  useEffect(() => {
    if (!fonts?.addEventListener) return
    const read = () => setLoading(fonts.status === 'loading')
    read()
    fonts.addEventListener('loading', read)
    fonts.addEventListener('loadingdone', read)
    fonts.addEventListener('loadingerror', read)
    return () => {
      fonts.removeEventListener('loading', read)
      fonts.removeEventListener('loadingdone', read)
      fonts.removeEventListener('loadingerror', read)
    }
  }, [fonts])
  return loading
}
