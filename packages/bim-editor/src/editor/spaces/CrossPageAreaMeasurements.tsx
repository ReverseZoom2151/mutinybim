'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import {
  CROSS_SOURCE_REFERENCE_MAX_PAGES, isPinnedPdfPage, measureCrossPageReferenceArea, measureCrossSourceReferenceArea,
  referenceMeasurementStatus, referencePagesMatch, samePdfRevisionAcrossPages,
  type CrossPageReferenceArea, type CrossSourceAreaMode, type CrossSourceAreaRegistration,
  type DrawingUnderlay, type ReferenceAreaComponent, type ReferenceMeasurement, type ReferencePageObservation,
} from '@permitzip/bim-kernel'
import { formatMeasure, PROFILE_METRIC_MM } from '@permitzip/bim-units'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Badge, Button, Input, NativeSelect } from '@permitzip/bim-ui'
import { newElementId } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'
import { observeReferencePage, type observeReferencePdfs } from './reference-pdf'

function availableAreas(u: DrawingUnderlay): readonly ReferenceMeasurement[] {
  return (u.referenceMeasurements ?? []).filter((row) =>
    row.kind === 'area' && !row.crossPageArea && referenceMeasurementStatus(u, row, row.source.sourceDigest) === 'accepted')
}

function AreaBalance({ area }: { readonly area: CrossPageReferenceArea }) {
  return <>
    <p className="text-sm">Gross {formatMeasure(area.gross, PROFILE_METRIC_MM)} · deducted {formatMeasure(area.excluded, PROFILE_METRIC_MM)} · net {formatMeasure(area.net, PROFILE_METRIC_MM)}</p>
    {area.alignment && <p className="text-sm">Aligned on {area.alignment.levelId} · overlap counted once ({formatMeasure(area.alignment.overlapRemoved, PROFILE_METRIC_MM)}) · worst control residual {formatMeasure(area.alignment.worstResidual, PROFILE_METRIC_MM)}</p>}
    <ul className="text-xs text-muted-foreground" aria-label="Separate page evidence">
      {area.sections.map((s) => <li key={s.underlayId}>
        {s.source.name} · page {s.source.page} · {s.measurementId} · {s.calibration.mmPerUnit} mm per PDF point · {formatMeasure(s.gross, PROFILE_METRIC_MM)} gross − {formatMeasure(s.excluded, PROFILE_METRIC_MM)} deducted
        <span className="block break-all">{s.source.sourceDigest}</span>
      </li>)}
    </ul>
  </>
}

type PointPairText = readonly [string, string]
type PagePick = { readonly underlayId: string; readonly measurementId: string }

function parsePair(inputs: PointPairText): [{ x: number; y: number }, { x: number; y: number }] | undefined {
  const points = inputs.map((text) => {
    const parts = text.trim().split(/[\s,]+/)
    if (parts.length !== 2 || parts.some((v) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(v))) return undefined
    const [x, y] = parts.map(Number)
    if (x === undefined || y === undefined || ![x, y].every((v) => Number.isFinite(v) && Math.abs(v) <= 1e9)) return undefined
    return { x, y }
  })
  return points[0] && points[1] ? [points[0], points[1]] : undefined
}

function ControlInputs({ description, units, inputs, disabled, update }: {
  readonly description: string
  readonly units: string
  readonly inputs: PointPairText
  readonly disabled: boolean
  readonly update: (value: PointPairText) => void
}) {
  return <div className="space-y-1">
    <p className="text-xs">{description} ({units})</p>
    <div className="flex flex-wrap gap-2">
      <Input aria-label={`${description} control A (${units})`} placeholder="Control A x, y" className="w-40" value={inputs[0]} disabled={disabled}
        onChange={(e) => update([e.target.value, inputs[1]])} />
      <Input aria-label={`${description} control B (${units})`} placeholder="Control B x, y" className="w-40" value={inputs[1]} disabled={disabled}
        onChange={(e) => update([inputs[0], e.target.value])} />
    </div>
  </div>
}

export function CrossPageAreaMeasurements({ projectId, first, underlays, observations, submit, editBlocked }: {
  readonly projectId: string
  readonly first: DrawingUnderlay
  readonly underlays: readonly DrawingUnderlay[]
  readonly observations?: Awaited<ReturnType<typeof observeReferencePdfs>>
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}) {
  const port = useEditorHost().data.underlays
  const [firstId, setFirstId] = useState('')
  const [secondId, setSecondId] = useState('')
  const [secondAreaId, setSecondAreaId] = useState('')
  const [mode, setMode] = useState<'two_pages' | CrossSourceAreaMode>('two_pages')
  const [chosen, setChosen] = useState<readonly PagePick[]>([])
  const [modelControls, setModelControls] = useState<PointPairText>(['', ''])
  const [pageControls, setPageControls] = useState<Record<string, PointPairText>>({})
  const [tolerance, setTolerance] = useState('')
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef({ projectId, underlays, editBlocked })
  latest.current = { projectId, underlays, editBlocked }
  const inFlight = useRef<AbortController | null>(null)
  useEffect(() => () => inFlight.current?.abort(), [])

  const byId = useMemo(() => new Map<string, DrawingUnderlay>(underlays.map((u) => [u.id, u])), [underlays])
  const getUnderlay = (id: string) => byId.get(id)
  const firstAreas = availableAreas(first)
  const crossSource = isPinnedPdfPage(first) && underlays.some((u) => u.id !== first.id && isPinnedPdfPage(u) && availableAreas(u).length > 0)
  const alternate = underlays.filter((u) => availableAreas(u).length > 0 && (mode === 'two_pages'
    ? samePdfRevisionAcrossPages(first, u)
    : isPinnedPdfPage(u) && u.id !== first.id && !chosen.some((selected) => selected.underlayId === u.id)))
  const second = alternate.find((u) => u.id === secondId)
  const secondAreas = second ? availableAreas(second) : []
  const a = firstAreas.find((row) => row.id === firstId)
  const b = secondAreas.find((row) => row.id === secondAreaId)
  const components = useMemo(() => {
    if (!a) return []
    const list: ReferenceAreaComponent[] = [{ underlay: first, measurement: a }]
    for (const { underlayId, measurementId } of chosen) {
      const underlay = byId.get(underlayId)
      const measurement = underlay && availableAreas(underlay).find((row) => row.id === measurementId)
      if (!underlay || !measurement) return []
      list.push({ underlay, measurement })
    }
    return list
  }, [a, byId, chosen, first])
  const registration = useMemo((): CrossSourceAreaRegistration | undefined => {
    if (mode !== 'aligned_union' || !tolerance.trim()) return undefined
    const modelAnchors = parsePair(modelControls)
    const toleranceMm = Number(tolerance)
    if (!modelAnchors || !Number.isFinite(toleranceMm)) return undefined
    const pages = []
    for (const { underlay } of components) {
      const points = parsePair(pageControls[underlay.id] ?? ['', ''])
      if (!points) return undefined
      pages.push({ underlayId: underlay.id, points })
    }
    return { modelAnchors, toleranceMm, pages }
  }, [components, mode, modelControls, pageControls, tolerance])
  const preview = useMemo(() => mode === 'two_pages'
    ? a && second && b ? measureCrossPageReferenceArea(first, a, second, b) : null
    : components.length >= 2 ? measureCrossSourceReferenceArea(components, mode, registration) : null,
  [a, b, components, first, mode, registration, second])
  const rows = first.referenceMeasurements?.filter((row) => row.crossPageArea) ?? []

  async function check(area: CrossPageReferenceArea, handle: (observedPages: ReferencePageObservation[]) => void) {
    if (editBlocked || inFlight.current) return
    const controller = new AbortController()
    inFlight.current = controller
    setWorking(true)
    setError(null)
    try {
      const observed: ReferencePageObservation[] = []
      // Re-read bounded inputs sequentially so twelve large PDFs are not held
      // or fetched at once, and stop promptly when the dialog is dismissed.
      for (const section of area.sections) {
        const page = getUnderlay(section.underlayId)
        if (!page) throw new Error('A registered page is no longer available.')
        observed.push(await observeReferencePage(port, projectId, page, controller.signal))
        if (controller.signal.aborted) return
      }
      if (controller.signal.aborted) return
      if (latest.current.underlays !== underlays || latest.current.projectId !== projectId || latest.current.editBlocked)
        throw new Error('The model changed while verifying the pages. Review the current selection and try again.')
      if (!referencePagesMatch(area.sections, observed))
        throw new Error('A page does not match the saved PDF revision and page size. Verify it and measure again.')
      handle(observed)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'The PDF pages could not be verified.')
    } finally {
      inFlight.current = null
      if (!controller.signal.aborted) setWorking(false)
    }
  }

  function record() {
    if (!preview || typeof preview === 'string' || !label.trim()) return
    void check(preview, (observedPages) => {
      const [a, b] = preview.sections
      const refused = mode === 'two_pages' ? submit({
        type: 'record_cross_page_reference_area', underlayId: a.underlayId, measurementId: newElementId('measurement'),
        label, firstMeasurementId: a.measurementId, secondUnderlayId: b.underlayId, secondMeasurementId: b.measurementId,
        observedPages: [observedPages[0]!, observedPages[1]!],
      }, 'Record area across PDF pages for review') : submit({
        type: 'record_cross_source_reference_area', measurementId: newElementId('measurement'), label, mode,
        components: preview.sections.map(({ underlayId, measurementId }) => ({ underlayId, measurementId })), observedPages,
        ...(registration ? { registration: { toleranceMm: registration.toleranceMm,
          modelAnchors: [...registration.modelAnchors], pages: registration.pages.map(({ underlayId, points }) => ({ underlayId, points: [...points] })) } } : {}),
      }, 'Record area across source files for review')
      setError(refused)
      if (!refused) setLabel('')
    })
  }

  function review(row: ReferenceMeasurement, state: 'accepted' | 'omitted' | 'pending') {
    if (!row.crossPageArea || editBlocked || !note.trim()) return
    const send = (observedPages?: ReferencePageObservation[]) => {
      const refused = submit({
        type: 'review_reference_measurement', underlayId: first.id, measurementId: row.id, review: state, note,
        ...(observedPages ? { observedPages } : {}),
      }, 'Review area across PDF pages')
      setError(refused)
      if (!refused) setNote('')
    }
    if (state === 'accepted') void check(row.crossPageArea, send)
    else send()
  }

  if (!rows.length && (!firstAreas.length || (!alternate.length && !crossSource))) return null
  return <section aria-label="Area across PDF pages" className="space-y-2 rounded-md border p-3">
    <h3 className="font-medium">Area across PDF pages</h3>
    <p className="text-sm text-muted-foreground">{mode === 'two_pages'
      ? 'Add two accepted areas from different pages of one pinned PDF. Only use this for separate physical scope. The pages are not aligned and overlaps are not checked across pages. This derived total does not add to model totals.'
      : 'Use separate scope only for distinct physical areas. Check shared controls to count overlap once across files. The reviewed total includes its source areas and does not add to model totals.'}</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {working && <p role="status" className="text-sm">Verifying PDF pages…</p>}
    {!editBlocked && firstAreas.length > 0 && (alternate.length > 0 || crossSource) ? <>
      {crossSource && <NativeSelect aria-label="Combine PDF areas by" value={mode} disabled={working} onChange={(e) => {
        const value = e.target.value
        if (value !== 'two_pages' && value !== 'separate_scope' && value !== 'aligned_union') return
        setMode(value); setSecondId(''); setSecondAreaId(''); setChosen([]); setError(null)
      }}>
        <option value="two_pages">Two pages of one PDF</option>
        <option value="separate_scope">Add areas from separate physical scopes</option>
        <option value="aligned_union">Check registered overlap across PDF files</option>
      </NativeSelect>}
      <div className="flex flex-wrap gap-2">
        <NativeSelect aria-label="Area on this page" value={firstId} disabled={working} onChange={(e) => setFirstId(e.target.value)}>
          <option value="">Area on this page</option>
          {firstAreas.map((r) => <option key={r.id} value={r.id}>{r.label} · {formatMeasure(r.quantity, PROFILE_METRIC_MM)}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Second registered PDF page" value={secondId} disabled={working} onChange={(e) => { setSecondId(e.target.value); setSecondAreaId('') }}>
          <option value="">Second registered PDF page</option>
          {alternate.map((u) => <option key={u.id} value={u.id}>{u.source.name} · page {u.source.page} · {u.id}</option>)}
        </NativeSelect>
        <NativeSelect aria-label="Area on the second page" value={secondAreaId} disabled={!second || working} onChange={(e) => setSecondAreaId(e.target.value)}>
          <option value="">Area on the second page</option>
          {secondAreas.map((r) => <option key={r.id} value={r.id}>{r.label} · {formatMeasure(r.quantity, PROFILE_METRIC_MM)}</option>)}
        </NativeSelect>
      </div>
      {mode !== 'two_pages' && <>
        <Button size="sm" variant="outline" disabled={!b || !second || working || chosen.length >= CROSS_SOURCE_REFERENCE_MAX_PAGES - 1} onClick={() => {
          if (!b || !second) return
          setChosen([...chosen, { underlayId: second.id, measurementId: b.id }])
          setSecondId(''); setSecondAreaId('')
        }}>Add selected page</Button>
        <ul aria-label="Additional selected pages" className="space-y-1">
          {chosen.map(({ underlayId, measurementId }) => <li key={underlayId} className="flex flex-wrap items-center gap-2 text-sm">
            <span>{getUnderlay(underlayId)?.source.name ?? underlayId} · {measurementId}</span>
            <Button size="sm" variant="ghost" disabled={working} aria-label={`Remove page ${underlayId}`}
              onClick={() => setChosen(chosen.filter((page) => page.underlayId !== underlayId))}>Remove</Button>
          </li>)}
        </ul>
        {mode === 'aligned_union' && components.length >= 2 && <div className="space-y-2 border-t pt-2">
          <p className="text-sm">Enter two points on this model level and the matching points from each page, listed in the same order. The pinned page origins, scales, and rotations must already align.</p>
          <ControlInputs description="Common model" units="mm" inputs={modelControls} disabled={working} update={setModelControls} />
          {components.map(({ underlay }) => <ControlInputs key={underlay.id} description={`${underlay.source.name} page ${underlay.source.page} (${underlay.id})`}
            units="PDF points" inputs={pageControls[underlay.id] ?? ['', '']} disabled={working}
            update={(controls) => setPageControls({ ...pageControls, [underlay.id]: controls })} />)}
          <Input aria-label="Maximum control residual (mm)" placeholder="Allowed residual in mm" className="w-48" value={tolerance} disabled={working}
            onChange={(e) => setTolerance(e.target.value)} />
        </div>}
      </>}
      {typeof preview === 'string' ? <p className="text-sm">{preview}</p> : preview ? <AreaBalance area={preview} /> : null}
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Combined area name" placeholder="Combined area name" maxLength={120} className="w-52" value={label} disabled={working} onChange={(e) => setLabel(e.target.value)} />
        <Button size="sm" onClick={record} disabled={working || !preview || typeof preview === 'string' || !label.trim()}>
          {mode === 'two_pages' ? 'Record two pages for review' : 'Record source areas for review'}
        </Button>
      </div>
    </> : null}
    {rows.length > 0 && !editBlocked ? <Input aria-label="Cross-page review reason" placeholder="Cross-page review reason" maxLength={400} value={note} disabled={working} onChange={(e) => setNote(e.target.value)} /> : null}
    <ul className="space-y-2">
      {rows.map((row) => {
        if (!row.crossPageArea) return null
        const status = referenceMeasurementStatus(first, row, undefined, { getUnderlay, ...observations })
        return <li key={row.id} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm"><span>{row.label}</span><Badge variant="secondary">{status}</Badge>
            {!editBlocked && status === 'pending' && <Button size="sm" variant="outline" disabled={working || !note.trim()} onClick={() => review(row, 'accepted')}>
              {row.crossPageArea.mode ? 'Accept verified sources' : 'Accept both pages'}
            </Button>}
            {!editBlocked && (status === 'omitted' ?
              <Button size="sm" variant="ghost" disabled={working || !note.trim()} onClick={() => review(row, 'pending')}>Reopen</Button> :
              <Button size="sm" variant="ghost" disabled={working || !note.trim()} onClick={() => review(row, 'omitted')}>Omit</Button>)}
          </div>
          <AreaBalance area={row.crossPageArea} />
          {row.reviewNote && <p className="text-xs text-muted-foreground">{row.reviewNote}</p>}
        </li>
      })}
    </ul>
  </section>
}
