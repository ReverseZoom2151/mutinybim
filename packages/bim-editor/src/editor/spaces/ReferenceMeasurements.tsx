'use client'

import { useEffect, useState, type MouseEvent } from 'react'
import {
  calibrateReferenceAxes, isCalibrated, measureReferencePoints, referenceAxesKey, referenceMeasurementStatus, referenceRegionFor, referenceRegionKey,
  REFERENCE_MEASUREMENT_MAX_POINTS, REFERENCE_MEASUREMENT_MAX_REGIONS, type DrawingUnderlay, type ReferenceMeasurementKind, type ReferenceMeasurementReview, type Vec2,
} from '@permitzip/bim-kernel'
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

type RegionDraft = {
  label: string
  method: 'two_points' | 'stated_scale'
  scale: string
  distance: string
  points: readonly Vec2[]
}
type AxesDraft = { horizontalMm: string; verticalMm: string; diagonalMm: string; toleranceMm: string; checkDiagonal: boolean; points: readonly Vec2[] }

function axesInput(draft: AxesDraft) {
  const [ha, hb, va, vb, a, b] = draft.points
  if (!ha || !hb || !va || !vb || !draft.horizontalMm || !draft.verticalMm) return null
  if (draft.checkDiagonal && (!a || !b || !draft.diagonalMm || !draft.toleranceMm)) return null
  return {
    horizontal: { a: ha, b: hb, distanceMm: Number(draft.horizontalMm) },
    vertical: { a: va, b: vb, distanceMm: Number(draft.verticalMm) },
    ...(draft.checkDiagonal && a && b ? { diagonal: { a, b, distanceMm: Number(draft.diagonalMm), toleranceMm: Number(draft.toleranceMm) } } : {}),
  }
}

function boundsFrom(a: Vec2, b: Vec2) {
  return { min: { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y) }, max: { x: Math.max(a.x, b.x), y: Math.max(a.y, b.y) } }
}

export function ReferenceMeasurements({ projectId, underlay, submit, editBlocked }: {
  readonly projectId: string
  readonly underlay: DrawingUnderlay
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}) {
  const port = useEditorHost().data.underlays
  const { provider, ref, page: pageNo, format } = underlay.source
  const [page, setPage] = useState<(Awaited<ReturnType<typeof readReferencePdf>> & { href: string }) | null>(null)
  const [failure, setFailure] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<ReferenceMeasurementKind>('count')
  const [points, setPoints] = useState<readonly Vec2[]>([])
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [coordinates, setCoordinates] = useState({ x: '', y: '' })
  const [regionDraft, setRegionDraft] = useState<RegionDraft | null>(null)
  const [axesDraft, setAxesDraft] = useState<AxesDraft | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    let href: string | undefined
    setPage(null)
    setPoints([])
    setRegionDraft(null)
    setAxesDraft(null)
    setFailure('')
    void readReferencePdf(port, projectId, { provider, ref, page: pageNo, format, name: '' }, controller.signal).then((value) => {
      if (controller.signal.aborted) return
      href = URL.createObjectURL(value.blob)
      setPage({ ...value, href })
    }, (err: unknown) => {
      if (!controller.signal.aborted) setFailure(err instanceof Error ? err.message : 'The PDF could not be verified.')
    })
    return () => { controller.abort(); if (href) URL.revokeObjectURL(href) }
  }, [port, projectId, provider, ref, pageNo, format, reload])

  const calibrated = isCalibrated(underlay) ? underlay.calibration : null
  const pinned = Boolean(page && underlay.source.sourceDigest === page.digest)
  const regions = underlay.referenceRegions
  const axes = underlay.referenceAxes
  const pageSize = { x: page?.info.width ?? 0, y: page?.info.height ?? 0 }
  const ready = pinned && (axes !== undefined || regions !== undefined || calibrated !== null)
  const region = regions ? referenceRegionFor(regions, kind, points, pageSize) : undefined
  const mmPerUnit = typeof region === 'object' ? region.mmPerUnit : calibrated?.mmPerUnit
  const value = axes && (axes.pageSize.x !== pageSize.x || axes.pageSize.y !== pageSize.y || regions)
    ? 'The current page does not match the saved X/Y correction.'
    : typeof region === 'string' ? region : measureReferencePoints(kind, points, pageSize, axes ?? mmPerUnit ?? 0)
  const rows = underlay.referenceMeasurements ?? []
  const selected = rows.find((row) => row.id === highlight && row.source.sourceDigest === page?.digest && row.source.ref === ref && row.source.page === pageNo)
  const displayPoints = regionDraft?.points ?? axesDraft?.points ?? selected?.points ?? points
  const displayKind = regionDraft || axesDraft ? 'count' : selected?.kind ?? kind
  const bounds = regionDraft?.points[0] && regionDraft.points[1] ? boundsFrom(regionDraft.points[0], regionDraft.points[1]) : null
  const targetPoints = axesDraft?.checkDiagonal ? 6 : axesDraft || regionDraft?.method === 'two_points' ? 4 : 2
  const draftInput = axesDraft ? axesInput(axesDraft) : null
  const proposedAxes = draftInput ? calibrateReferenceAxes(pageSize, draftInput.horizontal, draftInput.vertical, draftInput.diagonal) : undefined
  const axisGuides = axesDraft ? [axesDraft.points.slice(0, 2), axesDraft.points.slice(2, 4), axesDraft.points.slice(4, 6)] :
    axes && pinned ? [[axes.horizontal.a, axes.horizontal.b], [axes.vertical.a, axes.vertical.b],
      ...(axes.diagonalControl ? [[axes.diagonalControl.a, axes.diagonalControl.b]] : [])] : []
  const drafting = regionDraft !== null || axesDraft !== null
  const canDraw = !editBlocked && !verifying && (drafting ? pinned && !underlay.locked && (regionDraft?.points.length ?? axesDraft?.points.length ?? 4) < targetPoints :
    ready && (!regions || regions.regions.length > 0) && points.length < REFERENCE_MEASUREMENT_MAX_POINTS)
  function addPoint(point: Vec2) {
    if (!canDraw || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x > pageSize.x || point.y > pageSize.y) return
    setHighlight(null)
    if (regionDraft) {
      setRegionDraft((draft) => draft && draft.points.length < targetPoints ? { ...draft, points: [...draft.points, point] } : draft)
    } else if (axesDraft) {
      const [h, , v] = axesDraft.points
      const isHorizontal = axesDraft.points.length === 1 && h
      const isVertical = axesDraft.points.length === 3 && v
      const a = isHorizontal || isVertical
      let picked = point
      if (a) {
        const along = Math.abs(isHorizontal ? point.x - a.x : point.y - a.y)
        const across = Math.abs(isHorizontal ? point.y - a.y : point.x - a.x)
        // Allow sub-point pointing noise, but never silently turn a skewed span into an axis.
        if (across > Math.min(0.5, 0.005 * along)) {
          setError('That picked span is off axis. Re-pick the matching end. Skewed spans are not corrected.')
          return
        }
        picked = isHorizontal ? { x: point.x, y: a.y } : { x: a.x, y: point.y }
      }
      setError(null)
      setAxesDraft({ ...axesDraft, points: [...axesDraft.points, picked] })
    } else {
      setPoints((ps) => [...ps, point])
    }
  }
  function pick(event: MouseEvent<HTMLImageElement>) {
    const box = event.currentTarget.getBoundingClientRect()
    if (box.width > 0 && box.height > 0) addPoint(normalizedToSource({ x: (event.clientX - box.left) / box.width, y: (event.clientY - box.top) / box.height }, pageSize.x, pageSize.y))
  }
  async function checkCurrent(): Promise<string | null> {
    setError(null)
    if (!page) return null
    setVerifying(true)
    try {
      const current = await readReferencePdf(port, projectId, underlay.source, new AbortController().signal)
      if (current.digest !== page.digest || current.info.width !== pageSize.x || current.info.height !== pageSize.y) {
        setError('The PDF page changed while it was open. Verify the replacement and draw again.')
        setReload((n) => n + 1)
        return null
      }
      return current.digest
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The PDF could not be verified.')
      return null
    } finally { setVerifying(false) }
  }
  async function pinPage() {
    const digest = await checkCurrent()
    if (digest === null || !page) return
    setError(submit({ type: 'replace_reference_pdf', underlayId: underlay.id, source: { format: 'pdf', provider, ref, page: page.info.page, name: underlay.source.name, sourceDigest: digest } }, 'Pin PDF for reference measurement'))
  }
  async function record() {
    if (!ready || (!axes && !mmPerUnit) || typeof value === 'string') return
    const digest = await checkCurrent()
    if (digest === null) return
    const refused = submit({
      type: 'record_reference_measurement', underlayId: underlay.id, measurementId: newElementId('measurement'), label, kind,
      expectedDigest: digest, pageSize, points: [...points],
      ...(axes ? { expectedAxesKey: referenceAxesKey(axes) } : {
        expectedMmPerUnit: mmPerUnit, ...(typeof region === 'object' ? { expectedRegionKey: referenceRegionKey(region) } : {}),
      }),
    }, 'Record PDF measurement')
    setError(refused)
    if (!refused) { setPoints([]); setLabel('') }
  }
  async function saveAxes() {
    if (!draftInput || !proposedAxes || typeof proposedAxes === 'string') return
    const digest = await checkCurrent()
    if (!digest) return
    const refused = submit({
      type: 'calibrate_reference_measurement_axes', underlayId: underlay.id, calibrationId: newElementId('pdf-axes'), expectedDigest: digest, pageSize,
      ...draftInput,
    }, 'Calibrate independent PDF axes')
    setError(refused)
    if (!refused) { setAxesDraft(null); setPoints([]) }
  }
  async function saveRegion() {
    if (!regionDraft || !bounds) return
    const { method, scale, distance, points: [, , a, b] } = regionDraft
    const basis = method === 'stated_scale' ? { method, scale } : a && b ? { method, a, b, distanceMm: Number(distance) } : null
    if (!basis) return
    const digest = await checkCurrent()
    if (!digest) return
    const refused = submit({
      type: 'edit_reference_measurement_regions', underlayId: underlay.id, expectedDigest: digest, pageSize,
      edit: { action: 'add', regionId: newElementId('pdf-region'), label: regionDraft.label, bounds, basis },
    }, 'Calibrate PDF region')
    setError(refused)
    if (!refused) { setRegionDraft(null); setPoints([]) }
  }
  async function removeRegion(regionId: string) {
    const digest = await checkCurrent()
    if (!digest) return
    setError(submit({
      type: 'edit_reference_measurement_regions', underlayId: underlay.id, expectedDigest: digest, pageSize, edit: { action: 'remove', regionId },
    }, 'Remove PDF measurement region'))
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
        </div> : !calibrated && !regions && !axes && !drafting ? <Button size="sm" variant="outline" className="self-start" onClick={() => setCalibrating(true)} disabled={Boolean(editBlocked) || underlay.locked}>Set scale</Button> : null}
        {pinned && <div className="flex flex-col gap-2">
          {regions ? <p className="text-sm">Regional scales are active. Each trace must stay within one calibrated region. The whole-page scale is not used for measurements.</p> : null}
          {regions?.regions.length ? <ul className="space-y-1">
            {regions.regions.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="secondary">{r.label}</Badge>
              <span>{r.basis.method === 'stated_scale' ? r.basis.scale : `Two points · ${r.basis.distanceMm.toLocaleString()} mm`}</span>
              {!editBlocked && !underlay.locked && <Button variant="ghost" size="sm" onClick={() => void removeRegion(r.id)} disabled={verifying || regionDraft !== null}>Remove {r.label}</Button>}
            </li>)}
          </ul> : null}
          {!editBlocked && !underlay.locked && !drafting && !axes && <Button size="sm" variant="outline" className="self-start" disabled={verifying || (regions?.regions.length ?? 0) >= REFERENCE_MEASUREMENT_MAX_REGIONS} onClick={() => {
            setError(null); setHighlight(null); setRegionDraft({ label: '', method: 'two_points', scale: '', distance: '', points: [] })
          }}>Add calibrated region</Button>}
          {axes && <p className="text-sm">Independent X/Y calibration is active for this page. Horizontal span {axes.horizontal.distanceMm.toLocaleString()} mm · vertical span {axes.vertical.distanceMm.toLocaleString()} mm. {axes.diagonalControl ?
            `Independent diagonal residual ${axes.diagonalControl.residualMm.toFixed(2)} mm, tolerance ${axes.diagonalControl.toleranceMm} mm.` : 'Independent diagonal not checked.'}</p>}
          {!editBlocked && !underlay.locked && !drafting && !regions && <Button size="sm" variant="outline" className="self-start" disabled={verifying} onClick={() => {
            setError(null); setHighlight(null); setAxesDraft({ horizontalMm: '', verticalMm: '', diagonalMm: '', toleranceMm: '', checkDiagonal: false, points: [] })
          }}>{axes ? 'Recalibrate X and Y' : 'Set independent X/Y scales'}</Button>}
          {axesDraft && <>
            <p className="text-xs text-muted-foreground" role="status">{axesDraft.points.length < 2 ? 'Pick the ends of a known horizontal dimension. Off-axis picks are refused.' :
              axesDraft.points.length < 4 ? 'Pick the ends of a known vertical dimension. Off-axis picks are refused.' :
              axesDraft.checkDiagonal && axesDraft.points.length < 6 ? 'Pick the ends of an independently known diagonal dimension.' : 'Check the known distances before saving.'}</p>
            <p className="text-sm">Use this only for a stretched scan with known dimensions on both axes. It replaces the prior measurement scale but does not move or stretch the model overlay.</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Horizontal known distance in millimetres" type="number" placeholder="Horizontal distance (mm)" className="w-52" value={axesDraft.horizontalMm} onChange={(e) => setAxesDraft({ ...axesDraft, horizontalMm: e.target.value })} />
              <Input aria-label="Vertical known distance in millimetres" type="number" placeholder="Vertical distance (mm)" className="w-52" value={axesDraft.verticalMm} onChange={(e) => setAxesDraft({ ...axesDraft, verticalMm: e.target.value })} />
              <Button variant="outline" size="sm" aria-pressed={axesDraft.checkDiagonal} disabled={verifying} onClick={() =>
                setAxesDraft({ ...axesDraft, checkDiagonal: !axesDraft.checkDiagonal, points: axesDraft.points.slice(0, 4) })}>Check independent diagonal</Button>
              {axesDraft.checkDiagonal && <>
                <Input aria-label="Diagonal known distance in millimetres" type="number" value={axesDraft.diagonalMm}
                  onChange={(e) => setAxesDraft({ ...axesDraft, diagonalMm: e.target.value })} />
                <Input aria-label="Diagonal tolerance in millimetres" type="number" value={axesDraft.toleranceMm}
                  onChange={(e) => setAxesDraft({ ...axesDraft, toleranceMm: e.target.value })} />
              </>}
              <Button variant="outline" size="sm" disabled={!axesDraft.points.length || verifying} onClick={() => setAxesDraft({ ...axesDraft, points: axesDraft.points.slice(0, -1) })}>Undo axis point</Button>
              <Button size="sm" disabled={Boolean(editBlocked) || underlay.locked || verifying || !proposedAxes || typeof proposedAxes === 'string'} onClick={() => void saveAxes()}>Save X/Y scales</Button>
              <Button variant="ghost" size="sm" disabled={verifying} onClick={() => { setAxesDraft(null); setError(null) }}>Cancel X/Y calibration</Button>
            </div>
            {typeof proposedAxes === 'string' ? <p role="status" className="text-sm">{proposedAxes}</p> :
              proposedAxes?.diagonalControl && <p role="status" className="text-sm">Independent diagonal residual {proposedAxes.diagonalControl.residualMm.toFixed(2)} mm. This checks only one span.</p>}
          </>}
          {regionDraft && <>
            {!regions && <p className="text-sm">Saving the first region switches this page to regional scales. Earlier whole-page measurements are kept and marked stale.</p>}
            <p className="text-xs text-muted-foreground" role="status">{regionDraft.points.length < 2 ? 'Pick two opposite corners of the region.' : regionDraft.method === 'two_points' && regionDraft.points.length < 4 ? 'Pick two points a known distance apart inside the rectangle.' : 'Check the region and its scale before saving.'}</p>
            <div className="flex flex-wrap items-center gap-2">
              <Input aria-label="Region name" placeholder="Region name" maxLength={120} className="w-44" value={regionDraft.label} onChange={(e) => setRegionDraft({ ...regionDraft, label: e.target.value })} />
              <NativeSelect aria-label="Region calibration method" value={regionDraft.method} onChange={(e) => setRegionDraft({
                ...regionDraft, method: e.target.value === 'two_points' ? 'two_points' : 'stated_scale', points: regionDraft.points.slice(0, 2),
              })}><option value="two_points">Known distance</option><option value="stated_scale">Printed scale</option></NativeSelect>
              {regionDraft.method === 'two_points'
                ? <Input aria-label="Known distance in millimetres" type="number" placeholder="Distance (mm)" className="w-36" value={regionDraft.distance} onChange={(e) => setRegionDraft({ ...regionDraft, distance: e.target.value })} />
                : <Input aria-label="Printed scale for the region" placeholder="e.g. 1:50" maxLength={40} className="w-36" value={regionDraft.scale} onChange={(e) => setRegionDraft({ ...regionDraft, scale: e.target.value })} />}
              <Button variant="outline" size="sm" disabled={regionDraft.points.length === 0 || verifying} onClick={() => setRegionDraft({ ...regionDraft, points: regionDraft.points.slice(0, -1) })}>Undo region point</Button>
              <Button size="sm" disabled={Boolean(editBlocked) || underlay.locked || verifying || !regionDraft.label.trim() || regionDraft.points.length !== targetPoints ||
                !(regionDraft.method === 'two_points' ? Number(regionDraft.distance) > 0 : regionDraft.scale.trim())} onClick={() => void saveRegion()}>Save region</Button>
              <Button variant="ghost" size="sm" disabled={verifying} onClick={() => { setRegionDraft(null); setError(null) }}>Cancel region</Button>
            </div>
          </>}
        </div>}
        <div className="max-h-[45vh] overflow-auto rounded-md border">
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element -- exact verified page bytes */}
            <img className={`block w-full select-none ${canDraw ? 'cursor-crosshair' : ''}`} src={page.href} alt={`${underlay.source.name} page ${page.info.page}`} onClick={pick} draggable={false} />
            <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${pageSize.x} ${pageSize.y}`} preserveAspectRatio="none">
              {(pinned ? regions?.regions ?? [] : []).map((r) => <rect key={r.id} x={r.bounds.min.x} y={pageSize.y - r.bounds.max.y} width={r.bounds.max.x - r.bounds.min.x} height={r.bounds.max.y - r.bounds.min.y} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />)}
              {bounds && <rect x={bounds.min.x} y={pageSize.y - bounds.max.y} width={bounds.max.x - bounds.min.x} height={bounds.max.y - bounds.min.y} fill="none" stroke="var(--mutiny-selection)" strokeWidth={3} vectorEffect="non-scaling-stroke" />}
              {axisGuides.map((pair, i) => <polyline key={i} points={pair.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none" stroke="var(--mutiny-selection)" strokeDasharray="5 3" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
              {displayKind === 'area' && displayPoints.length >= 3
                ? <polygon points={displayPoints.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
                : displayKind !== 'count' && <polyline points={displayPoints.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
              {displayPoints.map((p, i) => <circle key={i} cx={p.x} cy={pageSize.y - p.y} r={Math.max(pageSize.x, pageSize.y) / 160} fill="var(--mutiny-selection)" />)}
            </svg>
          </div>
        </div>
        {ready && !editBlocked && !drafting ? <>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect aria-label="Measurement type" value={kind} onChange={(event) => { setKind(event.target.value as ReferenceMeasurementKind); setPoints([]); setHighlight(null) }}>
              <option value="count">Count</option><option value="length">Length</option><option value="area">Area</option>
            </NativeSelect>
            <Input aria-label="Measurement name" className="w-44" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Measurement name" />
            <Button size="sm" variant="outline" onClick={() => { setPoints((ps) => ps.slice(0, -1)); setHighlight(null) }} disabled={points.length === 0 || verifying}>Undo point</Button>
            <Button size="sm" onClick={() => void record()} disabled={!label.trim() || typeof value === 'string' || verifying}>Record for review</Button>
            <span className="text-xs text-muted-foreground" role="status">{typeof value === 'string' ? value : formatMeasure(value, PROFILE_METRIC_MM)}</span>
            {typeof region === 'object' && <Badge variant="secondary">{region.label}</Badge>}
          </div>
        </> : null}
        {(ready || drafting) && !editBlocked ? <>
          <div className="flex flex-wrap items-center gap-2">
            <Input aria-label="Page x in points" type="number" placeholder="Page x" className="w-24" value={coordinates.x} onChange={(e) => setCoordinates((c) => ({ ...c, x: e.target.value }))} />
            <Input aria-label="Page y in points from bottom" type="number" placeholder="Page y" className="w-24" value={coordinates.y} onChange={(e) => setCoordinates((c) => ({ ...c, y: e.target.value }))} />
            <Button size="sm" variant="outline" disabled={!canDraw || !coordinates.x || !coordinates.y} onClick={() => addPoint({ x: Number(coordinates.x), y: Number(coordinates.y) })}>Add page point</Button>
            <span className="text-xs text-muted-foreground">PDF points from the lower left</span>
          </div>
        </> : null}
      </> : null}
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
            <span className="basis-full text-xs text-muted-foreground">{row.source.name} · page {row.source.page}{row.region ? ` · ${row.region.label}` : row.axes ? ' · Independent X/Y scales' : ''}{row.reviewNote ? ` · ${row.reviewNote}` : ''}</span>
          </li>
        })}
      </ul>
      {calibrating && page && <CalibrateUnderlayDialog open onOpenChange={setCalibrating} projectId={projectId} underlay={underlay} modelAt={underlay.calibration?.modelOrigin ?? { x: 0, y: 0 }} submit={submit} verifiedPage={{ value: { ...page.info, imageUrl: page.href }, digest: page.digest }} />}
    </section>
  )
}
