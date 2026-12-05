'use client'

import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { isCalibrated, measureReferencePoints, referenceMeasurementStatus, REFERENCE_MEASUREMENT_MAX_POINTS, type DrawingUnderlay, type ReferenceMeasurementKind, type ReferenceMeasurementReview, type Vec2 } from '@permitzip/bim-kernel'
import { formatMeasure, PROFILE_METRIC_MM } from '@permitzip/bim-units'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { Badge } from '../../ui/badge'
import { NativeSelect } from '@permitzip/bim-ui'
import { normalizedToSource } from '../../contracts/bim/underlays/formats'
import { newElementId } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'
import { CalibrateUnderlayDialog } from './CalibrateUnderlayDialog'
import { readReferencePdf } from './reference-pdf'
import { LocalPdfTextSearch } from './LocalPdfTextSearch'
import { LocalPdfVectorTrace, vectorTraceMatchesPreview } from './LocalPdfVectorTrace'
import { LocalPdfVectorRepeats } from './LocalPdfVectorRepeats'
import type { VectorTraceSuggestion } from './local-pdf-vector'
import type { RepeatedVectorMarks } from './local-pdf-repeats'

export function ReferenceMeasurements({ projectId, underlay, submit, editBlocked }: {
  readonly projectId: string
  readonly underlay: DrawingUnderlay
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}) {
  const port = useEditorHost().data.underlays
  const { provider, ref, page: pageNo, format, sourceDigest } = underlay.source
  const pin = { ref, page: pageNo ?? 0, name: underlay.source.name, digest: sourceDigest ?? '' }
  const pinKey = JSON.stringify([projectId, underlay.id, provider, ref, pageNo, format, pin.digest])
  const [page, setPage] = useState<(Awaited<ReturnType<typeof readReferencePdf>> & { href: string }) | null>(null)
  const [failure, setFailure] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<ReferenceMeasurementKind>('count')
  const [savedPoints, setPoints] = useState<readonly Vec2[]>([])
  const [vectorDraft, setVectorDraft] = useState<{ readonly pinKey: string; readonly pageSize: Vec2 } | null>(null)
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [textAnchor, setTextAnchor] = useState<{ readonly point: Vec2; readonly pinKey: string; readonly pageSize: Vec2 } | null>(null)
  const [vectorTrace, setVectorTrace] = useState<VectorTraceSuggestion>()
  const [vectorMarks, setVectorMarks] = useState<RepeatedVectorMarks>()
  const pagePreview = useRef<HTMLDivElement>(null)
  const [reload, setReload] = useState(0)
  const [coordinates, setCoordinates] = useState({ x: '', y: '' })
  const latestPin = useRef(pinKey)
  const activeCheck = useRef<AbortController | null>(null)
  useLayoutEffect(() => { latestPin.current = pinKey }, [pinKey])
  useEffect(() => {
    const controller = new AbortController()
    let href: string | undefined
    setPage(null)
    setPoints([])
    setVectorDraft(null)
    setTextAnchor(null)
    setVectorTrace(undefined)
    setVectorMarks(undefined)
    setFailure('')
    void readReferencePdf(port, projectId, { provider, ref, page: pageNo, format, name: '' }, controller.signal).then((value) => {
      if (controller.signal.aborted) return
      href = URL.createObjectURL(value.blob)
      setPage({ ...value, href })
    }, (err: unknown) => {
      if (!controller.signal.aborted) setFailure(err instanceof Error ? err.message : 'The PDF could not be verified.')
    })
    return () => {
      controller.abort()
      activeCheck.current?.abort()
      if (href) URL.revokeObjectURL(href)
    }
  }, [port, projectId, underlay.id, provider, ref, pageNo, format, sourceDigest, reload])

  const calibrated = isCalibrated(underlay) ? underlay.calibration : null
  const pageSize = { x: page?.info.width ?? 0, y: page?.info.height ?? 0 }
  const verifiedPreviewSize = page && page.digest === pin.digest && page.info.fileId === ref && page.info.page === pageNo ? pageSize : undefined
  const ready = Boolean(calibrated && verifiedPreviewSize)
  const points = !vectorDraft || (vectorDraft.pinKey === pinKey && vectorDraft.pageSize.x === verifiedPreviewSize?.x &&
    vectorDraft.pageSize.y === verifiedPreviewSize.y) ? savedPoints : []
  const value = measureReferencePoints(kind, points, pageSize, calibrated?.mmPerUnit ?? 0)
  const rows = underlay.referenceMeasurements ?? []
  const selected = rows.find((row) => row.id === highlight && row.source.sourceDigest === page?.digest && row.source.ref === ref && row.source.page === pageNo)
  const displayPoints = selected?.points ?? points
  const displayKind = selected?.kind ?? kind
  const canDraw = ready && !editBlocked && points.length < REFERENCE_MEASUREMENT_MAX_POINTS
  const canUseVector = ready && !editBlocked && !underlay.locked && points.length === 0 && !verifying
  const shownVector = vectorTrace && vectorTraceMatchesPreview(vectorTrace, pin, verifiedPreviewSize) ? vectorTrace : undefined
  const shownMarks = vectorMarks && vectorTraceMatchesPreview(vectorMarks, pin, verifiedPreviewSize) ? vectorMarks : undefined
  function stageVectorDraft(trace: Pick<VectorTraceSuggestion, 'pin' | 'pageSize'> & { readonly points: readonly Vec2[] }, draftKind: 'count' | 'length') {
    if (!canUseVector || !vectorTraceMatchesPreview(trace, pin, verifiedPreviewSize)) return
    setVectorDraft({ pinKey, pageSize: trace.pageSize })
    setKind(draftKind); setPoints(trace.points); setHighlight(null); setVectorTrace(undefined); setVectorMarks(undefined)
    pagePreview.current?.scrollIntoView?.({ block: 'nearest' })
  }
  function addPoint(point: Vec2) {
    if (!canDraw || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x > pageSize.x || point.y > pageSize.y) return
    setHighlight(null)
    setPoints((ps) => [...ps, point])
  }
  function pick(event: MouseEvent<HTMLImageElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width > 0 && box.height > 0) addPoint(normalizedToSource({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }, pageSize.x, pageSize.y))
  }
  async function checkCurrent(): Promise<string | null> {
    setError(null)
    if (!page) return null
    activeCheck.current?.abort()
    const request = new AbortController()
    activeCheck.current = request
    setVerifying(true)
    try {
      const current = await readReferencePdf(port, projectId, underlay.source, request.signal)
      if (request.signal.aborted || pinKey !== latestPin.current) return null
      if (current.digest !== page.digest || current.info.fileId !== ref || current.info.page !== pageNo ||
          current.info.width !== pageSize.x || current.info.height !== pageSize.y) {
        setError('The PDF page changed while it was open. Verify the replacement and draw again.')
        setReload((n) => n + 1)
        return null
      }
      return current.digest
    } catch (err) {
      if (!request.signal.aborted && pinKey === latestPin.current) {
        setError(err instanceof Error ? err.message : 'The PDF could not be verified.')
      }
      return null
    } finally {
      if (activeCheck.current === request) {
        activeCheck.current = null
        setVerifying(false)
      }
    }
  }
  async function pinPage() {
    const digest = await checkCurrent()
    if (digest === null || !page) return
    setError(submit({ type: 'replace_reference_pdf', underlayId: underlay.id, source: { format: 'pdf', provider, ref, page: page.info.page, name: underlay.source.name, sourceDigest: digest } }, 'Pin PDF for reference measurement'))
  }
  async function record() {
    if (!ready || !calibrated || typeof value === 'string') return
    const digest = await checkCurrent()
    if (digest === null) return
    const refused = submit({ type: 'record_reference_measurement', underlayId: underlay.id, measurementId: newElementId('measurement'), label, kind, expectedDigest: digest, expectedPage: { provider, ref, page: pin.page }, expectedMmPerUnit: calibrated.mmPerUnit, pageSize, points: [...points] }, 'Record PDF measurement')
    setError(refused)
    if (!refused) { setPoints([]); setLabel('') }
  }
  async function review(measurementId: string, review: ReferenceMeasurementReview) {
    const digest = review === 'accepted' ? await checkCurrent() : null
    if (review === 'accepted' && !digest) return
    const refused = submit({ type: 'review_reference_measurement', underlayId: underlay.id, measurementId, review, ...(digest ? { observedDigest: digest } : {}), note }, 'Review PDF measurement')
    setError(refused)
    if (!refused) setNote('')
  }

  return (
    <section aria-label="PDF reference measurements" className="flex flex-col gap-3">
      {editBlocked && <p className="text-sm text-muted-foreground">{editBlocked}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {failure ? <div className="flex flex-wrap items-center gap-2"><p role="alert" className="text-sm">{failure}</p><Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>Retry page</Button></div> : null}
      {!page && !failure ? <p role="status" className="text-sm">Verifying the page…</p> : null}
      {page ? <>
        <p className="text-xs text-muted-foreground">{underlay.source.name} · page {page.info.page} · {page.digest.startsWith('preview-') ? 'Preview bytes verified' : 'PDF bytes identified by the host'}</p>
        {underlay.source.sourceDigest !== page.digest ? <div className="flex flex-wrap items-center gap-2">
          <p className="text-sm">{underlay.source.sourceDigest ? 'This page differs from the saved reference. Old measurements will be stale.' : 'Pin this page before taking measurements.'}</p>
          <Button size="sm" variant="outline" onClick={() => void pinPage()} disabled={Boolean(editBlocked) || verifying || underlay.locked}>Use current page and reset scale</Button>
        </div> : !calibrated ? <Button size="sm" variant="outline" className="self-start" onClick={() => setCalibrating(true)} disabled={Boolean(editBlocked) || underlay.locked}>Set scale</Button> : null}
        <div ref={pagePreview} className="max-h-[45vh] overflow-auto rounded-md border">
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element -- exact verified page bytes */}
            <img className={`block w-full select-none ${canDraw ? 'cursor-crosshair' : ''}`} src={page.href} alt={`${underlay.source.name} page ${page.info.page}`} onClick={pick} draggable={false} />
            <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${pageSize.x} ${pageSize.y}`} preserveAspectRatio="none">
              {displayKind === 'area' && displayPoints.length >= 3
                ? <polygon points={displayPoints.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                : displayKind !== 'count' && <polyline points={displayPoints.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
              {displayPoints.map((p, i) => <circle key={i} cx={p.x} cy={pageSize.y - p.y} r={Math.max(pageSize.x, pageSize.y) / 160} fill="var(--mutiny-selection)" />)}
              {textAnchor && verifiedPreviewSize && textAnchor.pinKey === pinKey &&
                textAnchor.pageSize.x === verifiedPreviewSize.x && textAnchor.pageSize.y === verifiedPreviewSize.y && <circle data-testid="pdf-text-origin"
                cx={textAnchor.point.x} cy={pageSize.y - textAnchor.point.y} r={Math.min(pageSize.x, pageSize.y) / 35}
                fill="none" stroke="var(--mutiny-selection)" strokeWidth={3} vectorEffect="non-scaling-stroke" />}
              {shownVector && <polyline data-testid="pdf-vector-suggestion" points={shownVector.points.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')}
                fill="none" stroke="var(--mutiny-selection)" strokeWidth={3} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />}
              {shownMarks?.matches.map((mark) => <g key={mark.stroke} data-testid="pdf-vector-repeat" data-exemplar={mark.stroke === shownMarks.exemplar.stroke}>
                <polyline points={mark.points.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none"
                  stroke="var(--mutiny-selection)" strokeWidth={3} strokeDasharray={mark.stroke === shownMarks.exemplar.stroke ? undefined : '5 3'} vectorEffect="non-scaling-stroke" />
                <circle cx={mark.point.x} cy={pageSize.y - mark.point.y} r={Math.min(pageSize.x, pageSize.y) / 55} fill="var(--mutiny-selection)" />
              </g>)}
            </svg>
          </div>
        </div>
        {ready && !editBlocked ? <>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect aria-label="Measurement type" value={kind} onChange={(event) => { setKind(event.target.value as ReferenceMeasurementKind); setPoints([]); setVectorDraft(null); setHighlight(null) }}>
              <option value="count">Count</option><option value="length">Length</option><option value="area">Area</option>
            </NativeSelect>
            <Input aria-label="Measurement name" className="w-44" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Measurement name" />
            <Button size="sm" variant="outline" onClick={() => { setPoints((ps) => ps.slice(0, -1)); setHighlight(null) }} disabled={points.length === 0 || verifying}>Undo point</Button>
            <Button size="sm" onClick={() => void record()} disabled={!label.trim() || typeof value === 'string' || verifying}>Record for review</Button>
            <span className="text-xs text-muted-foreground" role="status">{typeof value === 'string' ? value : formatMeasure(value, PROFILE_METRIC_MM)}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Page x in points" type="number" placeholder="Page x" className="w-24" value={coordinates.x} onChange={(e) => setCoordinates((c) => ({ ...c, x: e.target.value }))} />
            <Input aria-label="Page y in points from bottom" type="number" placeholder="Page y" className="w-24" value={coordinates.y} onChange={(e) => setCoordinates((c) => ({ ...c, y: e.target.value }))} />
            <Button size="sm" variant="outline" disabled={!canDraw || !coordinates.x || !coordinates.y} onClick={() => addPoint({ x: Number(coordinates.x), y: Number(coordinates.y) })}>Add page point</Button>
            <span className="text-xs text-muted-foreground">PDF points from the lower left</span>
          </div>
        </> : null}
      </> : null}
      <LocalPdfTextSearch key={pinKey} pin={pin} verifiedPreviewSize={verifiedPreviewSize}
        onLocate={(point) => {
          setTextAnchor(point && verifiedPreviewSize ? { point, pinKey, pageSize: verifiedPreviewSize } : null)
          if (point) pagePreview.current?.scrollIntoView?.({ block: 'nearest' })
        }} />
      <LocalPdfVectorTrace key={`vector:${pinKey}`} pin={pin} verifiedPreviewSize={verifiedPreviewSize} canUse={canUseVector}
        onLocate={(trace) => {
          setVectorTrace(trace)
          if (trace) { setVectorMarks(undefined); pagePreview.current?.scrollIntoView?.({ block: 'nearest' }) }
        }} onUse={(trace) => stageVectorDraft(trace, 'length')} />
      <LocalPdfVectorRepeats key={`repeats:${pinKey}`} pin={pin} verifiedPreviewSize={verifiedPreviewSize} canUse={canUseVector}
        onLocate={(marks) => {
          setVectorMarks(marks)
          if (marks) { setVectorTrace(undefined); pagePreview.current?.scrollIntoView?.({ block: 'nearest' }) }
        }} onUse={(marks) => stageVectorDraft(marks, 'count')} />
      {rows.length > 0 && !editBlocked ? <Input aria-label="Review reason" placeholder="Reason for accepting or omitting" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} /> : null}
      <ul className="space-y-1">
        {rows.map((row) => {
          const status = referenceMeasurementStatus(underlay, row, page?.digest)
          return <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
            <span>{row.label} · {formatMeasure(row.quantity, PROFILE_METRIC_MM)}</span><Badge variant="secondary">{status}</Badge>
            {row.source.sourceDigest === page?.digest && row.source.ref === ref && row.source.page === pageNo ? <Button variant="link" size="sm" onClick={() => setHighlight(row.id)}>Show on page</Button> : null}
            {!editBlocked && status === 'pending' ? <Button variant="outline" size="sm" onClick={() => void review(row.id, 'accepted')} disabled={!ready || !note.trim() || verifying}>Accept</Button> : null}
            {!editBlocked && status !== 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'omitted')} disabled={!note.trim() || verifying}>Omit</Button> : null}
            {!editBlocked && status === 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'pending')} disabled={!note.trim() || verifying}>Reopen</Button> : null}
            <span className="basis-full text-xs text-muted-foreground">{row.source.name} · page {row.source.page}{row.reviewNote ? ` · ${row.reviewNote}` : ''}</span>
          </li>
        })}
      </ul>
      {calibrating && page && <CalibrateUnderlayDialog open onOpenChange={setCalibrating} projectId={projectId} underlay={underlay} modelAt={underlay.calibration?.modelOrigin ?? { x: 0, y: 0 }} submit={submit} verifiedPage={{ value: { ...page.info, imageUrl: page.href }, digest: page.digest }} />}
    </section>
  )
}
