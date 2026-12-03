'use client'

import { useEffect, useState, type MouseEvent } from 'react'
import { isCalibrated, measureReferenceCompoundArea, measureReferencePoints, referenceMeasurementStatus, REFERENCE_AREA_MAX_DEDUCTIONS, REFERENCE_AREA_MAX_REGIONS, REFERENCE_MEASUREMENT_MAX_POINTS, type DrawingUnderlay, type ReferenceAreaRegion, type ReferenceMeasurementKind, type ReferenceMeasurementReview, type Vec2 } from '@permitzip/bim-kernel'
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

const EMPTY_REGION: ReferenceAreaRegion = { points: [], deductions: [] }
const FIRST_OUTLINE = { region: 0, deduction: null }

function MeasureOutline({ points, pageSize, closed, dashed, connect = true }: {
  points: readonly Vec2[]; pageSize: Vec2; closed?: boolean; dashed?: boolean; connect?: boolean
}) {
  const xy = points.map((p) => `${p.x},${pageSize.y - p.y}`).join(' ')
  const style = { fill: 'none', stroke: 'var(--mutiny-selection)', strokeWidth: 2, strokeDasharray: dashed ? '5 3' : undefined, vectorEffect: 'non-scaling-stroke' as const }
  return <g>
    {closed && points.length >= 3 ? <polygon points={xy} {...style} /> : connect && points.length >= 2 ? <polyline points={xy} {...style} /> : null}
    {points.map((p, i) => <circle key={i} cx={p.x} cy={pageSize.y - p.y} r={Math.max(pageSize.x, pageSize.y) / 160}
      fill={dashed ? 'none' : 'var(--mutiny-selection)'} stroke={dashed ? 'var(--mutiny-selection)' : undefined} vectorEffect="non-scaling-stroke" />)}
  </g>
}

export function ReferenceMeasurements({ projectId, underlay, submit, editBlocked }: {
  readonly projectId: string
  readonly underlay: DrawingUnderlay
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}) {
  const port = useEditorHost().data.underlays
  const { provider, ref, page: pageNo, format, sourceDigest: pinnedDigest } = underlay.source
  const calibrated = isCalibrated(underlay) ? underlay.calibration : null
  const mmPerUnit = calibrated?.mmPerUnit ?? 0
  const [page, setPage] = useState<(Awaited<ReturnType<typeof readReferencePdf>> & { href: string }) | null>(null)
  const [failure, setFailure] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [kind, setKind] = useState<ReferenceMeasurementKind>('count')
  const [points, setPoints] = useState<readonly Vec2[]>([])
  const [regions, setRegions] = useState<readonly ReferenceAreaRegion[]>([EMPTY_REGION])
  const [active, setActive] = useState<{ region: number; deduction: number | null }>(FIRST_OUTLINE)
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [verifying, setVerifying] = useState(false)
  const [calibrating, setCalibrating] = useState(false)
  const [highlight, setHighlight] = useState<string | null>(null)
  const [reload, setReload] = useState(0)
  const [coordinates, setCoordinates] = useState({ x: '', y: '' })
  useEffect(() => {
    const controller = new AbortController()
    let href: string | undefined
    setPage(null)
    setPoints([])
    setRegions([EMPTY_REGION])
    setActive(FIRST_OUTLINE)
    setHighlight(null)
    setFailure('')
    void readReferencePdf(port, projectId, { provider, ref, page: pageNo, format, name: '' }, controller.signal).then((value) => {
      if (controller.signal.aborted) return
      href = URL.createObjectURL(value.blob)
      setPage({ ...value, href })
    }, (err: unknown) => {
      if (!controller.signal.aborted) setFailure(err instanceof Error ? err.message : 'The PDF could not be verified.')
    })
    return () => { controller.abort(); if (href) URL.revokeObjectURL(href) }
  }, [port, projectId, provider, ref, pageNo, format, pinnedDigest, mmPerUnit, reload])

  const ready = Boolean(page && calibrated && pinnedDigest === page.digest)
  const pageSize = { x: page?.info.width ?? 0, y: page?.info.height ?? 0 }
  const areaBalance = kind === 'area' ? measureReferenceCompoundArea(regions, pageSize, mmPerUnit) : null
  const value = typeof areaBalance === 'object' && areaBalance ? areaBalance.net : areaBalance ?? measureReferencePoints(kind, points, pageSize, mmPerUnit)
  const activeRegion = regions[active.region] ?? EMPTY_REGION
  const activePoints = kind !== 'area' ? points : active.deduction === null ? activeRegion.points : activeRegion.deductions[active.deduction] ?? []
  const pointCount = kind !== 'area' ? points.length : regions.reduce((total, region) =>
    total + region.points.length + region.deductions.reduce((sum, loop) => sum + loop.length, 0), 0)
  const canDraw = ready && !editBlocked && !verifying && pointCount < REFERENCE_MEASUREMENT_MAX_POINTS
  const canAddOutline = canDraw && typeof value !== 'string' && pointCount <= REFERENCE_MEASUREMENT_MAX_POINTS - 3
  const rows = underlay.referenceMeasurements ?? []
  const isOnPage = (row: typeof rows[number]) => row.source.sourceDigest === page?.digest && row.source.provider === provider && row.source.ref === ref && row.source.page === pageNo
  const selected = rows.find((row) => row.id === highlight && isOnPage(row))
  const displayRegions = selected
    ? selected.kind !== 'area' ? null : selected.compoundArea?.regions.map((r) => ({ points: r.points, deductions: r.deductions.map((d) => d.points) })) ??
      [{ points: selected.points, deductions: selected.deduction ? [selected.deduction.points] : [] }]
    : kind === 'area' ? regions : null
  function resetDraft() {
    setPoints([])
    setRegions([EMPTY_REGION])
    setActive(FIRST_OUTLINE)
    setHighlight(null)
  }
  function updateOutline(change: (p: readonly Vec2[]) => readonly Vec2[]) {
    setHighlight(null)
    if (kind !== 'area') { setPoints(change); return }
    setRegions((current) => current.map((region, i) => i !== active.region ? region : active.deduction === null
      ? { ...region, points: change(region.points) }
      : { ...region, deductions: region.deductions.map((loop, j) => j === active.deduction ? change(loop) : loop) }))
  }
  function addPoint(point: Vec2) {
    if (!canDraw || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.y < 0 || point.x > pageSize.x || point.y > pageSize.y) return
    updateOutline((ps) => [...ps, point])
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
    if (!ready || !calibrated || typeof value === 'string') return
    const digest = await checkCurrent()
    if (digest === null) return
    const first = regions[0] ?? EMPTY_REGION
    const extra = regions.slice(1)
    const shape = kind !== 'area' ? { points: [...points] } :
      extra.length > 0 || first.deductions.length > 1 ? {
        points: [...first.points],
        compoundArea: {
          primaryDeductions: first.deductions.map((loop) => [...loop]),
          additionalRegions: extra.map((region) => ({ points: [...region.points], deductions: region.deductions.map((loop) => [...loop]) })),
        },
      } : { points: [...first.points], ...(first.deductions[0] ? { deductionPoints: [...first.deductions[0]] } : {}) }
    const refused = submit({
      type: 'record_reference_measurement', underlayId: underlay.id, measurementId: newElementId('measurement'), label, kind, expectedDigest: digest,
      expectedMmPerUnit: calibrated.mmPerUnit, pageSize, ...shape,
    }, 'Record PDF measurement')
    setError(refused)
    if (!refused) { resetDraft(); setLabel('') }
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
        <div className="max-h-[45vh] overflow-auto rounded-md border">
          <div className="relative">
            {/* eslint-disable-next-line @next/next/no-img-element -- exact verified page bytes */}
            <img className={`block w-full select-none ${canDraw ? 'cursor-crosshair' : ''}`} src={page.href} alt={`${underlay.source.name} page ${page.info.page}`} onClick={pick} draggable={false} />
            <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${pageSize.x} ${pageSize.y}`} preserveAspectRatio="none">
              {displayRegions ? displayRegions.map((region, i) => <g key={i}>
                <MeasureOutline points={region.points} pageSize={pageSize} closed />
                {region.deductions.map((loop, j) => <MeasureOutline key={j} points={loop} pageSize={pageSize} closed dashed />)}
              </g>) : <MeasureOutline points={selected?.points ?? points} pageSize={pageSize} connect={(selected?.kind ?? kind) !== 'count'} />}
            </svg>
          </div>
        </div>
        {ready && !editBlocked ? <>
          <div className="flex flex-wrap items-center gap-2">
            <NativeSelect aria-label="Measurement type" value={kind} onChange={(event) => { setKind(event.target.value as ReferenceMeasurementKind); resetDraft() }}>
              <option value="count">Count</option><option value="length">Length</option><option value="area">Area</option>
            </NativeSelect>
            <Input aria-label="Measurement name" className="w-44" maxLength={120} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Measurement name" />
            <Button size="sm" variant="outline" onClick={() => updateOutline((ps) => ps.slice(0, -1))} disabled={activePoints.length === 0 || verifying}>Undo point</Button>
            <Button size="sm" onClick={() => void record()} disabled={!label.trim() || typeof value === 'string' || verifying}>Record for review</Button>
            <span className="text-xs text-muted-foreground" role="status">{typeof value === 'string' ? value : areaBalance && typeof areaBalance === 'object' ?
              `Net ${formatMeasure(value, PROFILE_METRIC_MM)} · gross ${formatMeasure(areaBalance.gross, PROFILE_METRIC_MM)} · deducted ${formatMeasure(areaBalance.excluded, PROFILE_METRIC_MM)}` : formatMeasure(value, PROFILE_METRIC_MM)}</span>
          </div>
          {kind === 'area' && <div className="flex flex-wrap items-center gap-2">
            <NativeSelect aria-label="Outline to draw or edit" disabled={verifying} value={`${active.region}:${active.deduction ?? 'outer'}`} onChange={(event) => {
              const [region, loop] = event.target.value.split(':')
              setActive({ region: Number(region), deduction: loop === 'outer' ? null : Number(loop) }); setHighlight(null)
            }}>
              {regions.flatMap((region, i) => [
                <option key={`${i}:outer`} value={`${i}:outer`}>Region {i + 1} outline</option>,
                ...region.deductions.map((_, j) => <option key={`${i}:${j}`} value={`${i}:${j}`}>Region {i + 1} deduction {j + 1}</option>),
              ])}
            </NativeSelect>
            <Button size="sm" variant="outline" disabled={!canAddOutline || regions.length >= REFERENCE_AREA_MAX_REGIONS} onClick={() => {
              setRegions([...regions, EMPTY_REGION]); setActive({ region: regions.length, deduction: null }); setHighlight(null)
            }}>Add separate region</Button>
            <Button size="sm" variant="outline" disabled={!canAddOutline || activeRegion.deductions.length >= REFERENCE_AREA_MAX_DEDUCTIONS} onClick={() => {
              setRegions(regions.map((r, i) => i === active.region ? { ...r, deductions: [...r.deductions, []] } : r))
              setActive({ region: active.region, deduction: activeRegion.deductions.length }); setHighlight(null)
            }}>Add deduction</Button>
            {active.deduction !== null || active.region > 0 ? <Button size="sm" variant="ghost" disabled={verifying} onClick={() => {
              if (active.deduction === null) { setRegions(regions.filter((_, i) => i !== active.region)); setActive(FIRST_OUTLINE) }
              else {
                setRegions(regions.map((r, i) => i === active.region ? { ...r, deductions: r.deductions.filter((_, j) => j !== active.deduction) } : r))
                setActive({ region: active.region, deduction: null })
              }
              setHighlight(null)
            }}>{active.deduction === null ? 'Remove region and its deductions' : 'Remove deduction'}</Button> : null}
            <span className="text-xs text-muted-foreground">Regions must be separate. Dashed deductions stay inside their region.</span>
          </div>}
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
          const balance = row.compoundArea ?? row.deduction
          return <li key={row.id} className="flex flex-wrap items-center gap-2 rounded-md border p-2 text-sm">
            <span>{row.label} · {balance ? 'Net ' : ''}{formatMeasure(row.quantity, PROFILE_METRIC_MM)}</span><Badge variant="secondary">{status}</Badge>
            {isOnPage(row) ? <Button variant="link" size="sm" onClick={() => setHighlight(row.id)}>Show on page</Button> : null}
            {!editBlocked && status === 'pending' ? <Button variant="outline" size="sm" onClick={() => void review(row.id, 'accepted')} disabled={!ready || !note.trim() || verifying}>Accept</Button> : null}
            {!editBlocked && status !== 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'omitted')} disabled={!note.trim() || verifying}>Omit</Button> : null}
            {!editBlocked && status === 'omitted' ? <Button variant="ghost" size="sm" onClick={() => void review(row.id, 'pending')} disabled={!note.trim() || verifying}>Reopen</Button> : null}
            <span className="basis-full text-xs text-muted-foreground">{row.source.name} · page {row.source.page}{balance ?
              ` · Gross ${formatMeasure(balance.gross, PROFILE_METRIC_MM)} · deductions ${formatMeasure(balance.excluded, PROFILE_METRIC_MM)}` : ''}{row.reviewNote ? ` · ${row.reviewNote}` : ''}</span>
            {row.compoundArea ? <ol aria-label="Area by region" className="basis-full text-xs text-muted-foreground">
              {row.compoundArea.regions.map((region, i) => <li key={i}>Region {i + 1} · Gross {formatMeasure(region.gross, PROFILE_METRIC_MM)} · Net {formatMeasure(region.net, PROFILE_METRIC_MM)}
                {region.deductions.map((d, j) => <span key={j}> · Deduction {j + 1} {formatMeasure(d.excluded, PROFILE_METRIC_MM)}</span>)}</li>)}
            </ol> : null}
            {row.carriedFrom && <span className="basis-full break-all text-xs text-muted-foreground">Carried from {row.carriedFrom.source.name} · page {row.carriedFrom.source.page} · {row.carriedFrom.source.sourceDigest} · {row.carriedFrom.reviewReason}</span>}
          </li>
        })}
      </ul>
      {calibrating && page && <CalibrateUnderlayDialog open onOpenChange={setCalibrating} projectId={projectId} underlay={underlay} modelAt={underlay.calibration?.modelOrigin ?? { x: 0, y: 0 }} submit={submit} verifiedPage={{ value: { ...page.info, imageUrl: page.href }, digest: page.digest }} />}
    </section>
  )
}
