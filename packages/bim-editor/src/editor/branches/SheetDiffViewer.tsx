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

export type SheetDiffMode = 'overlay' | 'swipe' | 'side-by-side' | 'before' | 'after'

export interface SheetDiffViewerProps {
  readonly sheet: ImpactedSheet
  readonly beforeModel: ModelState
  readonly afterModel: ModelState
  readonly baseLabel: string
  readonly targetLabel: string
  readonly focusElementId?: string | null
  readonly onClose: () => void
  readonly onOpenSheet?: (sheetId: string) => void
}

function tintSvg(svg: string, strokeColor: string, fillColor: string): string {
  // Retint ink strokes/fills for Bluebeam-style red/green sheet comparison while leaving paper white intact.
  return svg
    .replace(/stroke="#(?:000000|000|111111|1e293b|0f172a|222222|333333|444444|555555|666666|777777|888888|999999|374151|475569|64748b|18181b|27272a)"/gi, `stroke="${strokeColor}"`)
    .replace(/fill="#(?:000000|000|111111|1e293b|0f172a|222222|333333|444444|555555|666666|374151|475569|18181b|27272a)"/gi, `fill="${fillColor}"`)
}

function parseViewBox(svg: string): { readonly w: number; readonly h: number } {
  const m = /viewBox="[^"]*?\s+([\d.]+)\s+([\d.]+)"/.exec(svg)
  const w = m ? Number(m[1]) : 914
  const h = m ? Number(m[2]) : 610
  return { w: Number.isFinite(w) && w > 0 ? w : 914, h: Number.isFinite(h) && h > 0 ? h : 610 }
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

export function SheetDiffViewer({
  sheet,
  beforeModel,
  afterModel,
  baseLabel,
  targetLabel,
  focusElementId,
  onClose,
  onOpenSheet,
}: SheetDiffViewerProps) {
  const [mode, setMode] = useState<SheetDiffMode>('overlay')
  const [showCallouts, setShowCallouts] = useState(true)
  const [swipePct, setSwipePct] = useState(50)
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 })
  const draggingRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)

  const { beforeSvg, afterSvg, beforeTinted, afterTinted, paper } = useMemo(() => {
    const bSvg = renderSheetSafe(beforeModel, sheet.sheetId)
    const aSvg = renderSheetSafe(afterModel, sheet.sheetId)
    const sample = aSvg ?? bSvg ?? ''
    const dims = parseViewBox(sample)
    return {
      beforeSvg: bSvg,
      afterSvg: aSvg,
      beforeTinted: bSvg ? tintSvg(bSvg, '#dc2626', '#dc2626') : null,
      afterTinted: aSvg ? tintSvg(aSvg, '#15803d', '#15803d') : null,
      paper: dims,
    }
  }, [beforeModel, afterModel, sheet.sheetId])

  const fitPage = useCallback(() => {
    setZoom(1)
    setPan({ x: 0, y: 0 })
  }, [])

  const zoomToHighlights = useCallback(
    (onlyElementId?: string | null) => {
      const targetHighlights = onlyElementId
        ? sheet.highlights.filter((h) => h.elementId === onlyElementId)
        : sheet.highlights
      const boxes = targetHighlights.length > 0 ? targetHighlights : sheet.highlights
      if (boxes.length === 0) {
        fitPage()
        return
      }
      const minX = Math.min(...boxes.map((b) => b.min.x))
      const minY = Math.min(...boxes.map((b) => b.min.y))
      const maxX = Math.max(...boxes.map((b) => b.max.x))
      const maxY = Math.max(...boxes.map((b) => b.max.y))
      const cx = (minX + maxX) / 2
      const cy = (minY + maxY) / 2
      const boxW = Math.max(40, maxX - minX + 60)
      const boxH = Math.max(30, maxY - minY + 45)
      const nextZoom = Math.max(1.25, Math.min(5, Math.min(paper.w / boxW, paper.h / boxH)))
      const stage = stageRef.current
      if (!stage) {
        setZoom(nextZoom)
        setPan({ x: 0, y: 0 })
        return
      }
      const rect = stage.getBoundingClientRect()
      const fitScale = Math.min((rect.width - 48) / paper.w, (rect.height - 48) / paper.h)
      const dxPaper = paper.w / 2 - cx
      const dyPaper = paper.h / 2 - cy
      setZoom(nextZoom)
      setPan({ x: dxPaper * fitScale * nextZoom, y: dyPaper * fitScale * nextZoom })
    },
    [fitPage, paper.h, paper.w, sheet.highlights],
  )

  useEffect(() => {
    if (focusElementId) zoomToHighlights(focusElementId)
    else fitPage()
  }, [focusElementId, sheet.sheetId, zoomToHighlights, fitPage])

  const handleWheel = useCallback((e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault()
    const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15
    setZoom((z) => Math.max(0.5, Math.min(8, z * factor)))
  }, [])

  const handlePointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    draggingRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y }
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [pan.x, pan.y])

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const d = draggingRef.current
    if (!d) return
    setPan({ x: d.origX + (e.clientX - d.startX), y: d.origY + (e.clientY - d.startY) })
  }, [])

  const handlePointerUp = useCallback(() => {
    draggingRef.current = null
  }, [])

  const calloutOverlay = showCallouts && sheet.highlights.length > 0 ? (
    <svg
      viewBox={`0 0 ${paper.w} ${paper.h}`}
      className="pointer-events-none absolute inset-0 h-full w-full"
      aria-label="Sheet change callouts"
    >
      {sheet.highlights.map((h, i) => {
        const { stroke, fill } = highlightColor(h.status)
        const w = Math.max(4, h.max.x - h.min.x)
        const hh = Math.max(4, h.max.y - h.min.y)
        const sw = Math.max(0.6, paper.w * 0.0016)
        const fs = Math.max(3.2, paper.w * 0.0062)
        const pillText = `${h.label} (${h.status})`
        const pillW = Math.min(paper.w - h.min.x - 2, Math.max(26, pillText.length * fs * 0.64 + sw * 4))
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

  const aspectRatio = `${paper.w} / ${paper.h}`

  return (
    <div
      data-testid="sheet-diff-viewer"
      className="pointer-events-auto absolute inset-0 z-20 flex flex-col bg-muted text-foreground"
    >
      {/* Top toolbar — shifted right margin when drawer is open on the right */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background px-3 py-2 pr-[25rem] text-xs shadow-xs">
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
                  if (m.id === 'side-by-side') fitPage()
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
            <Button type="button" size="sm" variant="outline" className="h-6 px-1.5" onClick={() => setZoom((z) => Math.max(0.5, z / 1.25))} aria-label="Zoom out">
              <ZoomOut className="size-3" />
            </Button>
            <span className="min-w-10 text-center font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
            <Button type="button" size="sm" variant="outline" className="h-6 px-1.5" onClick={() => setZoom((z) => Math.min(8, z * 1.25))} aria-label="Zoom in">
              <ZoomIn className="size-3" />
            </Button>
            <Button type="button" size="sm" variant="outline" className="h-6 px-2 text-xs" onClick={fitPage}>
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
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-background/85 px-3 py-1 pr-[25rem] text-[11px] text-muted-foreground">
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

      {/* Main interactive canvas stage (padded on right so drawer never covers the sheet center) */}
      <div
        ref={stageRef}
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative flex min-h-0 flex-1 cursor-grab items-center justify-center overflow-hidden p-4 pr-[25.5rem] active:cursor-grabbing select-none"
      >
        {mode === 'side-by-side' ? (
          <div
            className="grid w-full max-w-full grid-cols-2 gap-4"
            style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`, transformOrigin: 'center center' }}
          >
            <div className="flex flex-col gap-1">
              <div className="text-center text-[11px] font-medium text-red-700">Base: {baseLabel}</div>
              <div className="relative w-full overflow-hidden rounded-xs border border-border bg-white shadow-md" style={{ aspectRatio }}>
                {beforeSvg ? (
                  <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: beforeSvg }} />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet did not exist in {baseLabel}</div>
                )}
                {calloutOverlay}
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <div className="text-center text-[11px] font-medium text-green-700">Target: {targetLabel}</div>
              <div className="relative w-full overflow-hidden rounded-xs border border-border bg-white shadow-md" style={{ aspectRatio }}>
                {afterSvg ? (
                  <div className="absolute inset-0 [&>svg]:h-full [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: afterSvg }} />
                ) : (
                  <div className="flex h-full items-center justify-center text-xs text-muted-foreground">Sheet removed in {targetLabel}</div>
                )}
                {calloutOverlay}
              </div>
            </div>
          </div>
        ) : (
          <div
            className="relative max-h-full max-w-full overflow-hidden rounded-xs border border-border bg-white shadow-lg"
            style={{
              aspectRatio,
              height: 'min(100%, 74vh)',
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: 'center center',
            }}
          >
            {mode === 'overlay' ? (
              <>
                {beforeTinted ? (
                  <div
                    className="absolute inset-0 opacity-75 [&>svg]:h-full [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: beforeTinted }}
                  />
                ) : null}
                {afterTinted ? (
                  <div
                    className="absolute inset-0 opacity-80 mix-blend-multiply [&>svg]:h-full [&>svg]:w-full"
                    dangerouslySetInnerHTML={{ __html: afterTinted }}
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
  )
}
