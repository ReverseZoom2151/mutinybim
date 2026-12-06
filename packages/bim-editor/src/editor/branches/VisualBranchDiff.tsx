'use client'

import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { compareModelSnapshots, type BimElement, type BranchRef, type ModelDiffSummary, type ModelState } from '@permitzip/bim-kernel'
import { STATE_AT_MAX_IDS } from '@permitzip/bim-sync/branch-limits'
import type { ModelViewer3D } from '@permitzip/bim-viewer-3d'
import { Eye, GitCompare, X } from 'lucide-react'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from '../../ui/empty'
import { ScrollArea } from '../../ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { Spinner } from '../../ui/spinner'
import { buildDiffSolids } from './diff-solids'
import { ask, type BranchChannel } from './useBranches'

export type VisualCompareViewer = Pick<ModelViewer3D, 'setRedlineComparison' | 'setRedlineComparisonSide' | 'setHighlight' | 'setFocusIsolation'>

type CompareTarget =
  | { readonly kind: 'main'; readonly label: string }
  | { readonly kind: 'branch'; readonly branchId: string; readonly label: string }

type CompareLoadState =
  | { readonly status: 'idle' }
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly message: string }
  | {
      readonly status: 'ready'
      readonly targetRevision: number
      readonly diff: ModelDiffSummary
      readonly beforeElements: Readonly<Record<string, BimElement | null>>
      readonly afterElements: Readonly<Record<string, BimElement | null>>
      readonly truncated: boolean
    }

const MAIN_VALUE = '__main__'
const SIDES = [
  { side: 'both', label: 'Both' },
  { side: 'before', label: 'Base' },
  { side: 'after', label: 'Target' },
] as const

export interface VisualBranchDiffProps {
  readonly channel: BranchChannel | null
  readonly connected: boolean
  readonly model: ModelState | null
  readonly currentBranch: BranchRef | null
  readonly branches: readonly BranchRef[]
  readonly viewer: VisualCompareViewer | null
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onShowInModel: (ids: readonly string[], label?: string) => void
}

export function VisualBranchDiff({
  channel,
  connected,
  model,
  currentBranch,
  branches,
  viewer,
  open,
  onOpenChange,
  onShowInModel,
}: VisualBranchDiffProps) {
  const options = useMemo<readonly { readonly value: string; readonly target: CompareTarget }[]>(() => {
    const list: { value: string; target: CompareTarget }[] = []
    if (currentBranch) {
      list.push({ value: MAIN_VALUE, target: { kind: 'main', label: 'Main' } })
    }
    for (const b of branches) {
      if (b.state !== 'open') continue
      if (currentBranch && b.branchId === currentBranch.branchId) continue
      list.push({ value: b.branchId, target: { kind: 'branch', branchId: b.branchId, label: b.name } })
    }
    return list
  }, [branches, currentBranch])

  const [pickedValue, setPickedValue] = useState<string>('')
  const activeOption = useMemo(
    () => options.find((o) => o.value === pickedValue) ?? options[0] ?? null,
    [options, pickedValue],
  )
  const [side, setSide] = useState<(typeof SIDES)[number]['side']>('both')
  const [isolate, setIsolate] = useState(false)
  const [nonce, setNonce] = useState(0)
  const [load, setLoad] = useState<CompareLoadState>({ status: 'idle' })

  const retry = useCallback(() => setNonce((n) => n + 1), [])

  useEffect(() => {
    if (!open || !connected || !channel || !model || !activeOption) {
      setLoad({ status: 'idle' })
      return
    }
    let live = true
    setLoad({ status: 'loading' })
    const target = activeOption.target
    const fromMsg =
      target.kind === 'main'
        ? ({ model: 'main' as const, revision: 'head' as const })
        : ({ branchId: target.branchId, revision: 'head' as const })
    const stateModel =
      target.kind === 'main' ? ('main' as const) : ({ branchId: target.branchId })

    ask(channel, { type: 'changed_between', from: fromMsg, to: 'head' }, 'changed_between_result')
      .then(async (changed) => {
        if (!live) return
        const ids = changed.ids.slice(0, STATE_AT_MAX_IDS)
        const truncated = changed.ids.length > STATE_AT_MAX_IDS
        if (ids.length === 0) {
          setLoad({
            status: 'ready',
            targetRevision: model.revision,
            diff: { added: [], modified: [], removed: [], counts: { added: 0, modified: 0, removed: 0, total: 0 }, changedIds: [] },
            beforeElements: {},
            afterElements: {},
            truncated: false,
          })
          return
        }
        const other = await ask(channel, { type: 'state_at', model: stateModel, revision: 'head', ids }, 'state_at_result')
        if (!live) return
        const currentSlice: Record<string, BimElement | null> = {}
        for (const id of ids) currentSlice[id] = model.elements[id] ?? null
        const beforeElements = currentBranch ? other.elements : currentSlice
        const afterElements = currentBranch ? currentSlice : other.elements
        const diff = compareModelSnapshots(beforeElements, afterElements, ids)
        setLoad({ status: 'ready', targetRevision: other.revision, diff, beforeElements, afterElements, truncated })
      })
      .catch((err: unknown) => {
        if (!live) return
        setLoad({ status: 'error', message: err instanceof Error ? err.message : 'Could not compare branches.' })
      })
    return () => {
      live = false
    }
  }, [open, connected, channel, model, activeOption, currentBranch, nonce])

  const solids = useMemo(() => {
    if (!open || !model || load.status !== 'ready' || load.diff.changedIds.length === 0) return null
    return buildDiffSolids(model, load.beforeElements, load.afterElements, load.diff.changedIds)
  }, [open, model, load])

  useLayoutEffect(() => {
    if (!viewer) return
    if (!open || load.status !== 'ready' || load.diff.changedIds.length === 0) {
      viewer.setRedlineComparison(null)
      viewer.setHighlight(null)
      if (isolate) viewer.setFocusIsolation(null)
      return
    }
    const idSet = new Set(load.diff.changedIds)
    viewer.setRedlineComparison(solids && solids.geometricCount > 0 ? { before: solids.before, after: solids.after } : null)
    viewer.setHighlight(idSet)
    if (isolate) viewer.setFocusIsolation(idSet)
    else viewer.setFocusIsolation(null)
    return () => {
      viewer.setRedlineComparison(null)
      viewer.setHighlight(null)
      viewer.setFocusIsolation(null)
    }
  }, [viewer, open, load, solids, isolate])

  useLayoutEffect(() => {
    if (!viewer || !open) return
    viewer.setRedlineComparisonSide(side)
  }, [viewer, open, side])

  if (!open) return null

  const baseLabel = currentBranch ? (activeOption?.target.label ?? 'Main') : 'Main'
  const targetLabel = currentBranch ? currentBranch.name : (activeOption?.target.label ?? 'Branch')
  const allRows = load.status === 'ready' ? [...load.diff.added, ...load.diff.modified, ...load.diff.removed] : []

  return (
    <aside
      aria-label="Visual branch comparison"
      data-testid="visual-branch-diff-drawer"
      className="pointer-events-auto absolute right-3 top-3 z-20 flex max-h-[78vh] w-96 flex-col rounded-md border border-border bg-background text-foreground shadow-md"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex items-center gap-1.5 text-sm font-medium">
          <GitCompare className="size-4 text-muted-foreground" aria-hidden />
          <span>Compare branches</span>
        </div>
        <Button type="button" size="sm" variant="ghost" onClick={() => onOpenChange(false)} aria-label="Close branch comparison">
          <X className="size-4" />
        </Button>
      </div>

      <div className="flex flex-col gap-2 border-b border-border px-3 py-2 text-xs">
        {options.length === 0 ? (
          <p className="text-muted-foreground">No other open working copies to compare yet. Create a branch to compare changes.</p>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <span className="shrink-0 text-muted-foreground">Compare with</span>
              <Select value={activeOption?.value ?? ''} onValueChange={setPickedValue}>
                <SelectTrigger className="h-7 flex-1 text-xs" data-testid="visual-branch-diff-select">
                  <SelectValue placeholder="Choose branch" />
                </SelectTrigger>
                <SelectContent>
                  {options.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.target.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex items-center justify-between gap-1 text-[11px] text-muted-foreground">
              <span className="truncate">
                {baseLabel} → <strong className="font-medium text-foreground">{targetLabel}</strong>
              </span>
              {load.status === 'ready' ? <span>Rev {load.targetRevision}</span> : null}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1">
              <div className="flex items-center gap-1" role="group" aria-label="Comparison outlines">
                {SIDES.map(({ side: value, label }) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={side === value ? 'secondary' : 'outline'}
                    className="h-6 px-2 text-xs"
                    aria-pressed={side === value}
                    onClick={() => setSide(value)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <Button
                type="button"
                size="sm"
                variant={isolate ? 'secondary' : 'outline'}
                className="h-6 px-2 text-xs"
                aria-pressed={isolate}
                onClick={() => setIsolate((v) => !v)}
                data-testid="visual-branch-diff-isolate"
              >
                <Eye className="mr-1 size-3" aria-hidden />
                {isolate ? 'Showing changed' : 'Isolate'}
              </Button>
            </div>
          </>
        )}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-2 p-3 text-xs">
          {load.status === 'loading' ? (
            <div className="flex items-center gap-2 py-4 text-muted-foreground">
              <Spinner />
              <span>Comparing model records…</span>
            </div>
          ) : load.status === 'error' ? (
            <Alert variant="destructive">
              <AlertTitle>Comparison unavailable</AlertTitle>
              <AlertDescription>{load.message}</AlertDescription>
              <AlertAction>
                <Button type="button" size="sm" variant="outline" onClick={retry}>
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          ) : load.status === 'ready' && load.diff.counts.total === 0 ? (
            <Empty>
              <EmptyHeader>
                <EmptyTitle>No differences</EmptyTitle>
                <EmptyDescription>Both copies currently match on every compared element.</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : load.status === 'ready' ? (
            <>
              <div className="flex flex-wrap items-center gap-1.5" data-testid="visual-branch-diff-counts">
                <Badge variant="secondary">+{load.diff.counts.added} added</Badge>
                <Badge variant="outline">~{load.diff.counts.modified} modified</Badge>
                <Badge variant="destructive">-{load.diff.counts.removed} removed</Badge>
              </div>
              {load.truncated ? (
                <p className="text-[11px] text-muted-foreground">Showing the first {STATE_AT_MAX_IDS.toLocaleString('en-US')} changed records.</p>
              ) : null}
              <div className="flex flex-col gap-1.5">
                {allRows.map((row) => (
                  <div key={row.id} className="rounded-md border border-border p-2" data-testid="visual-branch-diff-row">
                    <div className="flex items-center justify-between gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="h-auto justify-start px-1 py-0.5 text-left text-xs font-medium"
                        onClick={() => onShowInModel([row.id], `${row.label} (${row.status})`)}
                      >
                        <span className="truncate">{row.label}</span>
                      </Button>
                      <Badge variant={row.status === 'removed' ? 'destructive' : row.status === 'added' ? 'secondary' : 'outline'}>
                        {row.status}
                      </Badge>
                    </div>
                    <div className="px-1 text-[11px] text-muted-foreground">
                      {row.kind} · <code>{row.id}</code>
                    </div>
                    {row.fields.length > 0 ? (
                      <ul className="mt-1.5 space-y-1 border-t border-border pt-1.5 px-1 text-[11px]">
                        {row.fields.slice(0, 5).map((f) => (
                          <li key={f.path} className="break-words">
                            <span className="font-medium text-foreground">{f.path}</span>:{' '}
                            <span className="text-muted-foreground line-through">{f.before}</span> →{' '}
                            <span className="text-foreground">{f.after}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </ScrollArea>
    </aside>
  )
}
