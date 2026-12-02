'use client'

import { useEffect, useState } from 'react'
import type { DrawingUnderlay, ReferenceMeasurement, Vec2 } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { isPinnedReferencePdf, readPlacedReferencePdf, readReferenceCitation, samePinnedReferencePage, type PinnedReferencePdf } from './reference-citation'

type Load = { readonly kind: 'loading' } | { readonly kind: 'ready'; readonly url: string } | { readonly kind: 'unavailable'; readonly reason: string }

export function ReferenceCitation({ projectId, row, placedSource, onBack }: {
  readonly projectId: string
  readonly row: ReferenceMeasurement
  readonly placedSource: DrawingUnderlay['source']
  readonly onBack: () => void
}) {
  const port = useEditorHost().data.underlays
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [fullPage, setFullPage] = useState(false)
  const [splitPin, setSplitPin] = useState<PinnedReferencePdf>()
  const isPlacedPin = isPinnedReferencePdf(placedSource)
  const canSplit = isPlacedPin && !samePinnedReferencePage(placedSource, row.source)
  useEffect(() => {
    const request = new AbortController()
    let url: string | undefined
    setLoad({ kind: 'loading' })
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
    {load.kind === 'loading' && <p role="status" className="text-sm">Verifying the cited page…</p>}
    {load.kind === 'unavailable' && <Alert variant="destructive">
      <AlertTitle>Cited source unavailable</AlertTitle>
      <AlertDescription>{load.reason} No other PDF revision was opened.</AlertDescription>
    </Alert>}
    {load.kind === 'ready' && <>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => setFullPage(!fullPage)}>{fullPage ? 'Focus saved region' : 'Show full page'}</Button>
        {splitPin ? <Button size="sm" variant="outline" onClick={() => setSplitPin(undefined)}>Close split view</Button>
          : canSplit ? <Button size="sm" variant="outline" onClick={() => setSplitPin({ ...placedSource })}>Split with placed page</Button> : null}
      </div>
      {!splitPin && !isPlacedPin && <p className="text-xs text-muted-foreground">The placed page has no saved PDF pin to open in split view.</p>}
      {splitPin && !samePinnedReferencePage(splitPin, placedSource) &&
        <p role="status" className="text-sm">The placed pin changed. Close and reopen the split to inspect it. This split keeps the page it opened with.</p>}
      <div className={splitPin ? 'grid gap-3 sm:grid-cols-2' : undefined}>
        <div className="min-w-0 space-y-1">
          {splitPin && <h4 className="text-sm font-medium">Cited measurement</h4>}
          <CitedPage row={row} url={load.url} fullPage={fullPage} onImageError={() => setLoad({ kind: 'unavailable', reason: 'The cited page image could not be displayed.' })} />
        </div>
        {splitPin && <PlacedPage projectId={projectId} source={splitPin} />}
      </div>
      {splitPin && <p className="text-xs text-muted-foreground">The panes are not aligned. The saved marks belong only to the cited page.</p>}
      <p className="text-xs text-muted-foreground">The outline shows the saved measurement. Viewing these pages does not change the measurement, review, or calibration.</p>
    </>}
  </section>
}

function PlacedPage({ projectId, source }: { readonly projectId: string; readonly source: PinnedReferencePdf }) {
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
      <svg role="img" aria-label="Verified placed PDF full page" viewBox={`0 0 ${load.pageSize.x} ${load.pageSize.y}`}
        className="block h-auto max-h-[45vh] w-full overflow-hidden rounded-md border">
        <image href={load.url} width={load.pageSize.x} height={load.pageSize.y} preserveAspectRatio="none"
          onError={() => setLoad({ kind: 'unavailable', reason: 'The placed page image could not be displayed.' })} />
      </svg>
    </>}
  </section>
}

function CitedPage({ row, url, fullPage, onImageError }: { readonly row: ReferenceMeasurement; readonly url: string; readonly fullPage: boolean; readonly onImageError: () => void }) {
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
  return <svg className="block h-auto max-h-[45vh] w-full overflow-hidden rounded-md border" role="img" aria-label="Verified PDF page with the saved measurement highlighted"
    viewBox={fullPage ? `0 0 ${width} ${height}` : `${viewX} ${viewY} ${viewW} ${viewH}`}>
    <image href={url} x={0} y={0} width={width} height={height} preserveAspectRatio="none" onError={onImageError} />
    <rect data-testid="citation-focus-bounds" x={x} y={y} width={right - x} height={bottom - y} fill="none" stroke="var(--mutiny-selection)"
      strokeWidth={2} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />
    {row.kind === 'area' ? <polygon points={path} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" /> :
      row.kind === 'length' ? <polyline points={path} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" /> : null}
    {points.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={pad / 2} fill="var(--mutiny-selection)" />)}
  </svg>
}
