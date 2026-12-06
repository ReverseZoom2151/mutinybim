'use client'

import { useEffect, useState } from 'react'
import { NativeSelect } from '@permitzip/bim-ui'
import type { DrawingUnderlay, ReferenceMeasurement, Vec2 } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { isPinnedReferencePdf, readPlacedReferencePdf, readReferenceCitation, samePinnedReferencePage, type PinnedReferencePdf } from './reference-citation'

type Load = { readonly kind: 'loading' } | { readonly kind: 'ready'; readonly url: string } | { readonly kind: 'unavailable'; readonly reason: string }

type Zoom = 1 | 2 | 4
type ViewPrefs = { readonly zoom: Zoom; readonly focus?: Vec2 }
const DEFAULT_VIEW: ViewPrefs = { zoom: 1 }

function ZoomChoice({ name, zoom, change }: { readonly name: string; readonly zoom: Zoom; readonly change: (zoom: Zoom) => void }) {
  return <NativeSelect aria-label={name} value={zoom} onChange={(event) => {
    const next = Number(event.target.value)
    if (next === 1 || next === 2 || next === 4) change(next)
  }}>
    <option value={1}>100% zoom</option>
    <option value={2}>200% zoom</option>
    <option value={4}>400% zoom</option>
  </NativeSelect>
}

function croppedViewBox(size: Vec2, base: readonly [number, number, number, number], zoom: Zoom, focus?: Vec2) {
  if (zoom === 1) return base.join(' ')
  const [x, y, w, h] = base
  const width = w / zoom, height = h / zoom
  const centerX = focus?.x ?? x + w / 2
  const centerY = focus ? size.y - focus.y : y + h / 2
  const left = Math.max(0, Math.min(size.x - width, centerX - width / 2))
  const top = Math.max(0, Math.min(size.y - height, centerY - height / 2))
  return [left, top, width, height].join(' ')
}

export function ReferenceCitation({ projectId, row, locator, placedSource, onBack }: {
  readonly projectId: string
  readonly row: ReferenceMeasurement
  readonly locator: string
  readonly placedSource: DrawingUnderlay['source']
  readonly onBack: () => void
}) {
  const port = useEditorHost().data.underlays
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [fullPage, setFullPage] = useState(false)
  const [citedZoom, setCitedZoom] = useState<Zoom>(1)
  const [showMarks, setShowMarks] = useState(true)
  const [placedPrefs, setPlacedPrefs] = useState<{ readonly pin: PinnedReferencePdf; readonly view: ViewPrefs }>()
  const [splitPin, setSplitPin] = useState<PinnedReferencePdf>()
  const isPlacedPin = isPinnedReferencePdf(placedSource)
  const canSplit = isPlacedPin && !samePinnedReferencePage(placedSource, row.source)
  useEffect(() => {
    const request = new AbortController()
    let url: string | undefined
    setLoad({ kind: 'loading' })
    setCitedZoom(1)
    setShowMarks(true)
    setFullPage(false)
    setSplitPin(undefined)
    setPlacedPrefs(undefined)
    void readReferenceCitation(port, projectId, row, request.signal).then((blob) => {
      if (request.signal.aborted) return
      url = URL.createObjectURL(blob)
      setLoad({ kind: 'ready', url })
    }).catch((err: unknown) => {
      if (!request.signal.aborted) setLoad({ kind: 'unavailable', reason: err instanceof Error ? err.message : 'The exact PDF revision could not be verified.' })
    })
    return () => { request.abort(); if (url) URL.revokeObjectURL(url) }
  }, [port, projectId, row])

  return <section aria-label="PDF source citation" className="space-y-3">
    <Button size="sm" variant="outline" onClick={onBack}>Back to PDF measurements</Button>
    <div>
      <h3 className="font-medium">{row.label}</h3>
      <p className="text-sm break-words">{row.source.name} · page {row.source.page}</p>
      {load.kind === 'ready' && <Badge variant="secondary">{row.source.sourceDigest.startsWith('preview-') ? 'Pinned preview verified' : 'Cited revision verified'}</Badge>}
    </div>
    {load.kind === 'ready' && <details className="space-y-2 rounded-md border p-2 text-sm">
      <summary>Show exact citation locator</summary>
      <p className="text-xs text-muted-foreground">Copy this text to reopen the same saved annotation and region in an authorized drawing view.</p>
      <Input aria-label="Exact citation locator" readOnly value={locator} />
    </details>}
    {load.kind === 'loading' && <p role="status" className="text-sm">Verifying the cited page…</p>}
    {load.kind === 'unavailable' && <Alert variant="destructive">
      <AlertTitle>Cited source unavailable</AlertTitle>
      <AlertDescription>{load.reason} No other PDF revision was opened.</AlertDescription>
    </Alert>}
    {load.kind === 'ready' && <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setFullPage(!fullPage)}>{fullPage ? 'Focus saved region' : 'Show full page'}</Button>
        <ZoomChoice name="Cited page zoom" zoom={citedZoom} change={setCitedZoom} />
        <Button size="sm" variant="outline" aria-pressed={showMarks} onClick={() => setShowMarks(!showMarks)}>Show saved measurement marks</Button>
        {splitPin ? <Button size="sm" variant="outline" onClick={() => setSplitPin(undefined)}>Close split view</Button>
          : canSplit ? <Button size="sm" variant="outline" onClick={() => setSplitPin({ ...placedSource })}>Split with placed page</Button> : null}
      </div>
      {!splitPin && !isPlacedPin && <p className="text-xs text-muted-foreground">The placed page has no saved PDF pin to open in split view.</p>}
      {splitPin && !samePinnedReferencePage(splitPin, placedSource) &&
        <p role="status" className="text-sm">The placed pin changed. Close and reopen the split to inspect it. This split keeps the page it opened with.</p>}
      <div className={splitPin ? 'grid gap-3 sm:grid-cols-2' : undefined}>
        <div className="min-w-0 space-y-1">
          {splitPin && <h4 className="text-sm font-medium">Cited measurement</h4>}
          <CitedPage row={row} url={load.url} fullPage={fullPage} zoom={citedZoom} showMarks={showMarks} onImageError={() => setLoad({ kind: 'unavailable', reason: 'The cited page image could not be displayed.' })} />
        </div>
        {splitPin && <PlacedPage key={JSON.stringify([splitPin.provider, splitPin.ref, splitPin.page, splitPin.sourceDigest])}
          projectId={projectId} source={splitPin}
          prefs={placedPrefs && samePinnedReferencePage(placedPrefs.pin, splitPin) ? placedPrefs.view : DEFAULT_VIEW}
          onPrefs={(view) => setPlacedPrefs({ pin: splitPin, view })} />}
      </div>
      {splitPin && <p className="text-xs text-muted-foreground">The panes are not aligned. The saved marks belong only to the cited page.</p>}
      <p className="text-xs text-muted-foreground">When visible, the outline shows the saved measurement. Viewing these pages does not change the measurement, review, or calibration.</p>
    </>}
  </section>
}

function PlacedPage({ projectId, source, prefs, onPrefs }: {
  readonly projectId: string; readonly source: PinnedReferencePdf; readonly prefs: ViewPrefs; readonly onPrefs: (view: ViewPrefs) => void
}) {
  const [x, setX] = useState(String(prefs.focus?.x ?? ''))
  const [y, setY] = useState(String(prefs.focus?.y ?? ''))
  const focus = { x: Number(x), y: Number(y) }
  const port = useEditorHost().data.underlays
  const [load, setLoad] = useState<Exclude<Load, { kind: 'ready' }> | { readonly kind: 'ready'; readonly url: string; readonly pageSize: Vec2 }>({ kind: 'loading' })
  useEffect(() => {
    const request = new AbortController()
    let url: string | undefined
    setLoad({ kind: 'loading' })
    void readPlacedReferencePdf(port, projectId, source, request.signal).then(({ blob, pageSize }) => {
      if (request.signal.aborted) return
      url = URL.createObjectURL(blob)
      setLoad({ kind: 'ready', url, pageSize })
    }).catch((err: unknown) => {
      if (!request.signal.aborted) setLoad({ kind: 'unavailable', reason: err instanceof Error ? err.message : 'The exact placed page could not be verified.' })
    })
    return () => { request.abort(); if (url) URL.revokeObjectURL(url) }
  }, [port, projectId, source])

  return <section aria-label="Placed PDF pin" className="min-w-0 space-y-1">
    <h4 className="text-sm font-medium">Placed page at split opening</h4>
    <p className="break-words text-sm">{source.name} · page {source.page} · {source.sourceDigest.slice(-10)}</p>
    {load.kind === 'loading' && <p role="status" className="text-sm">Verifying the placed pin…</p>}
    {load.kind === 'unavailable' && <Alert variant="destructive">
      <AlertTitle>Placed source unavailable</AlertTitle>
      <AlertDescription>{load.reason} No other PDF revision was opened.</AlertDescription>
    </Alert>}
    {load.kind === 'ready' && <>
      <Badge variant="secondary">{source.sourceDigest.startsWith('preview-') ? 'Placed preview verified' : 'Placed PDF pin verified'}</Badge>
      <div className="flex flex-wrap gap-2">
        <ZoomChoice name="Placed page zoom" zoom={prefs.zoom} change={(zoom) => onPrefs({ ...prefs, zoom })} />
        <Button size="sm" variant="outline" onClick={() => { onPrefs(DEFAULT_VIEW); setX(''); setY('') }}>Reset placed view</Button>
      </div>
      <svg role="img" aria-label={prefs.zoom === 1 ? 'Verified placed PDF full page' : 'Verified placed PDF detail'} viewBox={croppedViewBox(load.pageSize, [0, 0, load.pageSize.x, load.pageSize.y], prefs.zoom, prefs.focus)}
        className="block h-auto max-h-[45vh] w-full overflow-hidden rounded-md border">
        <image href={load.url} width={load.pageSize.x} height={load.pageSize.y} preserveAspectRatio="none"
          onError={() => setLoad({ kind: 'unavailable', reason: 'The placed page image could not be displayed.' })} />
      </svg>
      {prefs.zoom !== 1 && <>
        <p className="text-xs text-muted-foreground">Focus only this placed page using its PDF points from the lower left. No alignment to the cited sheet is assumed.</p>
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Placed focus X" type="number" step="any" className="w-24" value={x} onChange={(e) => setX(e.target.value)} />
          <Input aria-label="Placed focus Y" type="number" step="any" className="w-24" value={y} onChange={(e) => setY(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!x.trim() || !y.trim() || !Number.isFinite(focus.x) || !Number.isFinite(focus.y) ||
            focus.x < 0 || focus.y < 0 || focus.x > load.pageSize.x || focus.y > load.pageSize.y}
            onClick={() => onPrefs({ ...prefs, focus })}>Focus placed point</Button>
        </div>
      </>}
    </>}
  </section>
}

function CitedPage({ row, url, fullPage, zoom, showMarks, onImageError }: {
  readonly row: ReferenceMeasurement; readonly url: string; readonly fullPage: boolean
  readonly zoom: Zoom; readonly showMarks: boolean; readonly onImageError: () => void
}) {
  const { x: width, y: height } = row.pageSize
  const points = row.points.map((p) => ({ x: p.x, y: height - p.y }))
  const pad = Math.min(width, height) / 75
  const x = Math.max(0, Math.min(...points.map((p) => p.x)) - pad)
  const y = Math.max(0, Math.min(...points.map((p) => p.y)) - pad)
  const right = Math.min(width, Math.max(...points.map((p) => p.x)) + pad)
  const bottom = Math.min(height, Math.max(...points.map((p) => p.y)) + pad)
  const viewW = Math.min(width, Math.max(right - x + 2 * pad, width / 4))
  const viewH = Math.min(height, Math.max(bottom - y + 2 * pad, height / 4))
  const viewX = Math.max(0, Math.min(width - viewW, (x + right - viewW) / 2))
  const viewY = Math.max(0, Math.min(height - viewH, (y + bottom - viewH) / 2))
  const path = points.map((p) => `${p.x},${p.y}`).join(' ')
  return <svg className="block h-auto max-h-[45vh] w-full overflow-hidden rounded-md border" role="img" aria-label={showMarks ? 'Verified PDF page with the saved measurement highlighted' : 'Verified cited PDF page with marks hidden'}
    viewBox={croppedViewBox(row.pageSize, fullPage ? [0, 0, width, height] : [viewX, viewY, viewW, viewH], zoom)}>
    <image href={url} x={0} y={0} width={width} height={height} preserveAspectRatio="none" onError={onImageError} />
    {showMarks && <>
    <rect data-testid="citation-focus-bounds" x={x} y={y} width={right - x} height={bottom - y} fill="none" stroke="var(--mutiny-selection)"
      strokeWidth={2} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
    {row.kind === 'area' ? <polygon points={path} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" /> :
      row.kind === 'length' ? <polyline points={path} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
    {points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={pad / 2} fill="var(--mutiny-selection)" />)}
    </>}
  </svg>
}
