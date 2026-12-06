'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  buildSheetSceneFor,
  sceneToSvg,
  type ImpactedSheet,
  type ModelState,
  type SheetImpactHighlight,
} from '@permitzip/bim-kernel'
import {
  Columns2,
  ExternalLink,
  Eye,
  Focus,
  Layers,
  Maximize2,
  SlidersHorizontal,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { useDrawingZoom } from '../views-sheets/drawing-zoom'

export type SheetDiffMode = 'overlay' | 'swipe' | 'side-by-side' | 'before' | 'after'

export interface SheetDiffViewerProps {
  readonly sheet: ImpactedSheet
  readonly beforeModel: ModelState
  readonly afterModel: ModelState
  readonly baseLabel: string
  readonly targetLabel: string
  readonly focusElementId?: string | null
  /** Horizontal reserve for the floating right-hand review drawer (defaults to 25.5rem). */
  readonly drawerReserveClass?: string
  readonly onClose: () => void
  readonly onOpenSheet?: (sheetId: string) => void
}

function parseViewBox(svg: string): { readonly x: number; readonly y: number } {
  const m = /viewBox="[^"]*?\s+([\d.]+)\s+([\d.]+)"/.exec(svg)
  const x = m ? Number(m[1]) : 914
  const y = m ? Number(m[2]) : 610
  return { x: Number.isFinite(x) && x > 0 ? x : 914, y: Number.isFinite(y) && y > 0 ? y : 610 }
}

function highlightColor(status: SheetImpactHighlight['status']): { stroke: string; fill: string } {
  if (status === 'added') return { stroke: '#15803d', fill: 'rgba(22, 163, 74, 0.14)' }
  if (status === 'removed') return { stroke: '#dc2626', fill: 'rgba(220, 38, 38, 0.14)' }
  return { stroke: '#d97706', fill: 'rgba(217, 119, 6, 0.14)' }
}

function renderSheetSafe(model: ModelState, sheetId: string): string | null {
  const el = model.elements[sheetId]
  if (!el || el.kind !== 'sheet' || ('deleted' in el && el.deleted)) return null
  try {
    const scene = buildSheetSceneFor(model, sheetId, { projectName: '', includeMarkups: true, includeResolvedMarkups: false })
    return sceneToSvg(scene)
  } catch {
    return null
  }
}

const MODES: readonly { readonly id: SheetDiffMode; readonly label: string }[] = [
  { id: 'overlay', label: 'Overlay' },
  { id: 'swipe', label: 'Swipe' },
  { id: 'side-by-side', label: 'Side-by-side' },
  { id: 'before', label: 'Base' },
  { id: 'after', label: 'Target' },
]

const SPREAD_GAP_MM = 24

export function SheetDiffViewer({
  sheet,
  beforeModel,
  afterModel,
  baseLabel,
  targetLabel,
  focusElementId,
  drawerReserveClass = 'pr-[25.5rem]',
  onClose,
  onOpenSheet,
}: SheetDiffViewerProps) {
  const [mode, setMode] = useState<SheetDiffMode>('overlay')
  const [showCallouts, setShowCallouts] = useState(true)
  const [swipePct, setSwipePct] = useState(50)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const paperRef = useRef<HTMLDivElement | null>(null)

  const { beforeSvg, afterSvg, paper } = useMemo(() => {
    const bSvg = renderSheetSafe(beforeModel, sheet.sheetId)
    const aSvg = renderSheetSafe(afterModel, sheet.sheetId)
    const sample = aSvg ?? bSvg ?? ''
    return {
      beforeSvg: bSvg,
      afterSvg: aSvg,
      paper: parseViewBox(sample),
    }
  }, [beforeModel, afterModel, sheet.sheetId])

  // Side-by-side lays out two sheets across one virtual spread so the exact same
  // useDrawingZoom primitive handles both single-sheet and side-by-side panning/zooming.
  const spreadPaper = useMemo(
    () => (mode === 'side-by-side' ? { x: paper.x * 2 + SPREAD_GAP_MM, y: paper.y } : paper),
    [mode, paper],
  )

  // Shared sheet camera primitive (exact same trackpad/pinch/mouse-wheel/drag feel as normal sheets).
  const zoomControl = useDrawingZoom(viewportRef, paperRef, spreadPaper)
  const { fit, zoomToPaperBox } = zoomControl

  const zoomToHighlights = useCallback(
    (onlyElementId?: string | null) => {
      const targetHighlights = onlyElementId
        ? sheet.highlights.filter((h) => h.elementId === onlyElementId)
        : sheet.highlights
      const boxes = targetHighlights.length > 0 ? targetHighlights : sheet.highlights
      if (boxes.length === 0) {
        fit()
        return
      }
      const minX = Math.min(...boxes.map((b) => b.min.x))
      const minY = Math.min(...boxes.map((b) => b.min.y))
      const maxX = Math.max(...boxes.map((b) => b.max.x))
      const maxY = Math.max(...boxes.map((b) => b.max.y))
      zoomToPaperBox({ min: { x: minX, y: minY }, max: { x: maxX, y: maxY } })
    },
    [fit, sheet.highlights, zoomToPaperBox],
  )

  useEffect(() => {
    if (focusElementId) zoomToHighlights(focusElementId)
    else fit()
  }, [focusElementId, sheet.sheetId, zoomToHighlights, fit])

  const calloutOverlay = showCallouts && sheet.highlights.length > 0 ? (
    <svg
      viewBox={`0 0 ${paper.x} ${paper.y}`}
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-label="Sheet change callouts"
    >
      {sheet.highlights.map((h, i) => {
        const { stroke, fill } = highlightColor(h.status)
        const w = Math.max(4, h.max.x - h.min.x)
        const hh = Math.max(4, h.max.y - h.min.y)
        const sw = Math.max(0.6, paper.x * 0.0016)
        const fs = Math.max(3.2, paper.x * 0.0062)
        const pillText = `${h.label} (${h.status})`
        const pillW = Math.min(paper.x - h.min.x - 2, Math.max(26, pillText.length * fs * 0.64 + sw * 4))
        return (
          <g key={`${h.elementId}-${h.viewportId ?? i}`}>
            <rect
              x={h.min.x}
              y={h.min.y}
              width={w}
              height={hh}
              fill={fill}
              stroke={stroke}
              strokeWidth={sw}
              strokeDasharray={`${sw * 3} ${sw * 1.8}`}
              rx={sw}
            />
            <rect
              x={h.min.x}
              y={Math.max(1, h.min.y - fs * 1.65)}
              width={pillW}
              height={fs * 1.5}
              fill={stroke}
              rx={sw * 0.7}
            />
            <text
              x={h.min.x + sw * 2}
              y={Math.max(fs, h.min.y - fs * 0.5)}
              fill="#ffffff"
              fontSize={fs}
              fontFamily="system-ui, -apple-system, sans-serif"
              fontWeight={600}
            >
              {pillText}
            </text>
          </g>
        )
      })}
    </svg>
  ) : null

  return (
    <div
      data-testid="sheet-diff-viewer"
      className="pointer-events-auto absolute inset-0 z-20 flex flex-col bg-muted text-foreground"
    >
      {/* Universal color-matrix filters: tints ANY ink (black, gray, or colored MEP/discipline ink) to red/green while keeping white paper pure white */}
      <svg className="pointer-events-none absolute size-0 overflow-hidden" aria-hidden>
        <defs>
          <filter id="mutiny-sheet-diff-red" colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="
                0.04 0.08 0.02 0 0.86
                0.26 0.50 0.09 0 0.15
                0.26 0.50 0.09 0 0.15
                0    0    0    1 0
              "
            />
          </filter>
          <filter id="mutiny-sheet-diff-green" colorInterpolationFilters="sRGB">
            <feColorMatrix
              type="matrix"
              values="
                0.27 0.54 0.11 0 0.08
                0.15 0.29 0.06 0 0.50
                0.23 0.45 0.08 0 0.24
                0    0    0    1 0
              "
            />
          </filter>
        </defs>
      </svg>

      {/* Top toolbar */}
      <div className={`flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background px-3 py-2 text-xs shadow-xs ${drawerReserveClass}`}>
        <div className="flex min-w-0 items-center gap-2">
          <Badge variant="secondary" className="font-mono">
            {sheet.number}
          </Badge>
          <span className="truncate font-medium">{sheet.name}</span>
          <span className="hidden text-muted-foreground sm:inline">
            ({baseLabel} → {targetLabel})
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="flex items-center gap-1" role="group" aria-label="Sheet comparison mode">
            {MODES.map((m) => (
              <Button
                key={m.id}
                type="button"
                size="sm"
                variant={mode === m.id ? 'secondary' : 'outline'}
                className="h-6 px-2 text-xs"
                aria-pressed={mode === m.id}
                onClick={() => {
                  setMode(m.id)
                  if (m.id === 'side-by-side') fit()
                }}
                data-testid={`sheet-diff-mode-${m.id}`}
              >
                {m.id === 'overlay' ? <Layers className="mr-1 size-3" aria-hidden /> : null}
                {m.id === 'swipe' ? <SlidersHorizontal className="mr-1 size-3" aria-hidden /> : null}
                {m.id === 'side-by-side' ? <Columns2 className="mr-1 size-3" aria-hidden /> : null}
                {m.label}
              </Button>
            ))}
          </div>

          <Button
            type="button"
            size="sm"
            variant={showCallouts ? 'secondary' : 'outline'}
            className="h-6 px-2 text-xs"
            aria-pressed={showCallouts}
            onClick={() => setShowCallouts((v) => !v)}
            data-testid="sheet-diff-callouts"
          >
            <Eye className="mr-1 size-3" aria-hidden />
            Callouts ({sheet.highlights.length})
          </Button>

          <div className="flex items-center gap-1 border-l border-border pl-1.5">
            <Button type="button" size="sm" variant="outline" className="h-6 px-1.5" onClick={zoomControl.zoomOut} aria-label="Zoom out">
              <ZoomOut className="size-3" />
            </Button>
            <span className="min-w-10 text-center font-mono text-[11px]" data-testid="sheet-diff-zoom-pct">
              {zoomControl.percent}%
            </span>
            <Button type="button" size="sm" variant="outline" className="h-6 px-1.5" onClick={zoomControl.zoomIn} aria-label="Zoom in">
              <ZoomIn className="size-3" />
            </Button>
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={fit}>
              <Maximize2 className="mr-1 size-3" aria-hidden />
              Fit
            </Button>
            {sheet.highlights.length > 0 ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-6 px-2 text-xs"
                onClick={() => zoomToHighlights()}
                data-testid="sheet-diff-zoom-changes"
              >
                <Focus className="mr-1 size-3" aria-hidden />
                Zoom to changes
              </Button>
            ) : null}
          </div>

          {onOpenSheet ? (
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={() => onOpenSheet(sheet.sheetId)}>
              <ExternalLink className="mr-1 size-3" aria-hidden />
              Open sheet
            </Button>
          ) : null}

          <Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={onClose} data-testid="sheet-diff-close">
            <X className="mr-1 size-3" aria-hidden />
            Back to model
          </Button>
        </div>
      </div>

      {/* Color legend & swipe control */}
      <div className={`flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/85 px-3 py-1 text-[11px] text-muted-foreground ${drawerReserveClass}`}>
        <div className="flex flex-wrap items-center gap-3">
          {mode === 'overlay' ? (
            <>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2.5 rounded-xs bg-red-600" /> Base / Removed ({baseLabel})
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2.5 rounded-xs bg-green-700" /> Target / Added ({targetLabel})
              </span>
              <span className="inline-flex items-center gap-1">
                <span className="inline-block size-2.5 rounded-xs bg-amber-600" /> Modified callout
              </span>
            </>
          ) : (
            <span>{sheet.reasons.join(' · ')}</span>
          )}
        </div>
        {mode === 'swipe' ? (
          <label className="flex items-center gap-2 text-foreground">
            <span>{baseLabel}</span>
            <input
              type="range"
              min={0}
              max={100}
              value={swipePct}
              onChange={(e) => setSwipePct(Number(e.target.value))}
              className="w-40 accent-primary"
              aria-label="Swipe between base and target sheet"
              data-testid="sheet-diff-swipe-slider"
            />
            <span>{targetLabel} ({swipePct}%)</span>
          </label>
        ) : null}
      </div>

      {/* Main interactive stage — exact unobstructed width beside the drawer, driven by useDrawingZoom */}
      <div className={`relative flex min-h-0 flex-1 ${drawerReserveClass}`}>
        <div
          ref={viewportRef}
          className="relative h-full w-full cursor-grab overflow-hidden active:cursor-grabbing select-none touch-none"
          data-testid="sheet-diff-viewport"
        >
          <div ref={paperRef} style={zoomControl.paperStyle} className="will-change-transform">
            {mode === 'side-by-side' ? (
              <div className="grid h-full w-full grid-cols-2 gap-3">
                <div className="relative h-full w-full overflow-hidden rounded-xs border border-border bg-white shadow-md">
                  <div className="pointer-events-none absolute left-2 top-2 z-10 rounded bg-red-600/90 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs">
                    Base: {baseLabel}
                  </div>
                  {beforeSvg ? (
                    <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: beforeSvg }} />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet did not exist in {baseLabel}</div>
                  )}
                  {calloutOverlay}
                </div>
                <div className="relative h-full w-full overflow-hidden rounded-xs border border-border bg-white shadow-md">
                  <div className="pointer-events-none absolute left-2 top-2 z-10 rounded bg-green-700/90 px-1.5 py-0.5 text-[10px] font-medium text-white shadow-xs">
                    Target: {targetLabel}
                  </div>
                  {afterSvg ? (
                    <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: afterSvg }} />
                  ) : (
                    <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet removed in {targetLabel}</div>
                  )}
                  {calloutOverlay}
                </div>
              </div>
            ) : (
              <div className="relative h-full w-full overflow-hidden rounded-xs border border-border bg-white shadow-lg">
                {mode === 'overlay' ? (
                  <>
                    {beforeSvg ? (
                      <div
                        className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full"
                        style={{ filter: 'url(#mutiny-sheet-diff-red)' }}
                        dangerouslySetInnerHTML={{ __html: beforeSvg }}
                      />
                    ) : null}
                    {afterSvg ? (
                      <div
                        className="absolute inset-0 mix-blend-multiply [&>svg]:h-full [&>svg]:w-full"
                        style={{ filter: 'url(#mutiny-sheet-diff-green)' }}
                        dangerouslySetInnerHTML={{ __html: afterSvg }}
                      />
                    ) : null}
                    {calloutOverlay}
                  </>
                ) : mode === 'swipe' ? (
                  <>
                    {beforeSvg ? (
                      <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: beforeSvg }} />
                    ) : null}
                    {afterSvg ? (
                      <div
                        className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full"
                        style={{ clipPath: `inset(0 0 0 ${swipePct}%)` }}
                        dangerouslySetInnerHTML={{ __html: afterSvg }}
                      />
                    ) : null}
                    {calloutOverlay}
                    <div
                      className="pointer-events-none absolute inset-y-0 w-0.5 bg-primary shadow-sm"
                      style={{ left: `${swipePct}%` }}
                    />
                  </>
                ) : mode === 'before' ? (
                  <>
                    {beforeSvg ? (
                      <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: beforeSvg }} />
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet did not exist in {baseLabel}</div>
                    )}
                    {calloutOverlay}
                  </>
                ) : (
                  <>
                    {afterSvg ? (
                      <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: afterSvg }} />
                    ) : (
                      <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet removed in {targetLabel}</div>
                    )}
                    {calloutOverlay}
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
