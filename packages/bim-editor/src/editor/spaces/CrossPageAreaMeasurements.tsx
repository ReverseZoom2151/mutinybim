'use client'

import { useEffect, useRef, useState } from 'react'
import {
  measureCrossPageReferenceArea, referenceMeasurementStatus, referencePagesMatch, samePdfRevisionAcrossPages,
  type CrossPageReferenceArea, type DrawingUnderlay, type ReferenceMeasurement, type ReferencePageObservation,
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
    <ul className="text-xs text-muted-foreground" aria-label="Separate page evidence">
      {area.sections.map((s) => <li key={s.underlayId}>
        {s.source.name} · page {s.source.page} · {s.measurementId} · {s.calibration.mmPerUnit} mm per PDF point · {formatMeasure(s.gross, PROFILE_METRIC_MM)} gross − {formatMeasure(s.excluded, PROFILE_METRIC_MM)} deducted
        <span className="block break-all">{s.source.sourceDigest}</span>
      </li>)}
    </ul>
  </>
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
  const [label, setLabel] = useState('')
  const [note, setNote] = useState('')
  const [working, setWorking] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const latest = useRef({ projectId, underlays, editBlocked })
  latest.current = { projectId, underlays, editBlocked }
  const inFlight = useRef<AbortController | null>(null)
  useEffect(() => () => inFlight.current?.abort(), [])

  const getUnderlay = (id: string) => underlays.find((u) => u.id === id)
  const firstAreas = availableAreas(first)
  const alternate = underlays.filter((u) => samePdfRevisionAcrossPages(first, u) && availableAreas(u).length > 0)
  const second = alternate.find((u) => u.id === secondId)
  const secondAreas = second ? availableAreas(second) : []
  const a = firstAreas.find((row) => row.id === firstId)
  const b = secondAreas.find((row) => row.id === secondAreaId)
  const preview = a && second && b ? measureCrossPageReferenceArea(first, a, second, b) : null
  const rows = first.referenceMeasurements?.filter((row) => row.crossPageArea) ?? []

  async function check(area: CrossPageReferenceArea, handle: (observedPages: [ReferencePageObservation, ReferencePageObservation]) => void) {
    if (editBlocked || inFlight.current) return
    const controller = new AbortController()
    inFlight.current = controller
    setWorking(true)
    setError(null)
    try {
      const [, other] = area.sections
      const secondPage = getUnderlay(other.underlayId)
      if (!secondPage) throw new Error('The other registered page is no longer available.')
      const observed = await Promise.all([
        observeReferencePage(port, projectId, first, controller.signal),
        observeReferencePage(port, projectId, secondPage, controller.signal),
      ])
      if (controller.signal.aborted) return
      if (latest.current.underlays !== underlays || latest.current.projectId !== projectId || latest.current.editBlocked)
        throw new Error('The model changed while verifying the pages. Review the current selection and try again.')
      if (!referencePagesMatch(area.sections, observed))
        throw new Error('A page does not match the saved PDF revision and page size. Verify it and measure again.')
      handle(observed)
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Both PDF pages could not be verified.')
    } finally {
      inFlight.current = null
      if (!controller.signal.aborted) setWorking(false)
    }
  }

  function record() {
    if (!preview || typeof preview === 'string' || !label.trim()) return
    void check(preview, (observedPages) => {
      const [a, b] = preview.sections
      const refused = submit({
        type: 'record_cross_page_reference_area', underlayId: a.underlayId, measurementId: newElementId('measurement'),
        label, firstMeasurementId: a.measurementId, secondUnderlayId: b.underlayId, secondMeasurementId: b.measurementId, observedPages,
      }, 'Record area across PDF pages for review')
      setError(refused)
      if (!refused) setLabel('')
    })
  }

  function review(row: ReferenceMeasurement, state: 'accepted' | 'omitted' | 'pending') {
    if (!row.crossPageArea || editBlocked || !note.trim()) return
    const send = (observedPages?: [ReferencePageObservation, ReferencePageObservation]) => {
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

  if (!rows.length && (!firstAreas.length || !alternate.length)) return null
  return <section aria-label="Area across PDF pages" className="space-y-2 rounded-md border p-3">
    <h3 className="font-medium">Area across PDF pages</h3>
    <p className="text-sm text-muted-foreground">Add two accepted areas from different pages of one pinned PDF. Only use this for separate physical scope. The pages are not aligned and overlaps are not checked across pages. This derived total already includes both page areas and does not add to model totals.</p>
    {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    {working && <p role="status" className="text-sm">Verifying both PDF pages…</p>}
    {!editBlocked && firstAreas.length > 0 && alternate.length > 0 ? <>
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
      {typeof preview === 'string' ? <p className="text-sm">{preview}</p> : preview ? <AreaBalance area={preview} /> : null}
      <div className="flex flex-wrap gap-2">
        <Input aria-label="Combined area name" placeholder="Combined area name" maxLength={120} className="w-52" value={label} disabled={working} onChange={(e) => setLabel(e.target.value)} />
        <Button size="sm" onClick={record} disabled={working || !preview || typeof preview === 'string' || !label.trim()}>Record two pages for review</Button>
      </div>
    </> : null}
    {rows.length > 0 && !editBlocked ? <Input aria-label="Cross-page review reason" placeholder="Cross-page review reason" maxLength={400} value={note} disabled={working} onChange={(e) => setNote(e.target.value)} /> : null}
    <ul className="space-y-2">
      {rows.map((row) => {
        if (!row.crossPageArea) return null
        const status = referenceMeasurementStatus(first, row, undefined, { getUnderlay, ...observations })
        return <li key={row.id} className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-sm"><span>{row.label}</span><Badge variant="secondary">{status}</Badge>
            {!editBlocked && status === 'pending' && <Button size="sm" variant="outline" disabled={working || !note.trim()} onClick={() => review(row, 'accepted')}>Accept both pages</Button>}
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
