'use client'

import { useEffect, useRef, useState } from 'react'
import { isCalibrated, pdfMatchesReferencePin, previewReferenceAreaCarryForward, REFERENCE_PDF_BYTES_DIGEST,
  type Command, type DrawingUnderlay, type ModelState, type PdfChangeRegion, type ReferencePdfSourcePin, type Vec2 } from '@permitzip/bim-kernel'
import { formatMeasure, PROFILE_METRIC_MM } from '@permitzip/bim-units'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button, Input, NativeSelect } from '@permitzip/bim-ui'
import { newElementId } from '../placement'
import type { SubmitCommand } from '../views-sheets/types'
import type { PdfImpactReview } from './pdf-revision-impact'
import { readPinnedPdfRevision, type PinnedPdfRevision } from './pdf-revision-pair'

type CarryCommand = Extract<Command, { type: 'carry_forward_reference_area' }>
type Draft = { readonly command: CarryCommand; readonly row: Exclude<ReturnType<typeof previewReferenceAreaCarryForward>, string> }

export interface PdfCarryForwardContext {
  /** Return null if the active model is not saved or has edits still in flight. */
  readonly readConfirmed: () => ModelState | null
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}

interface Props {
  readonly projectId: string
  readonly underlays: readonly DrawingUnderlay[]
  readonly earlier: PinnedPdfRevision & { readonly pageSize: Vec2 }
  readonly later: PinnedPdfRevision & { readonly pageSize: Vec2; readonly url: string }
  readonly earlierAnchors: readonly Vec2[]
  readonly laterAnchors: readonly Vec2[]
  readonly regions: readonly PdfChangeRegion[]
  readonly impact: PdfImpactReview
  readonly context: PdfCarryForwardContext
}

const sourcePin = ({ provider, ref, page, sourceDigest }: ReferencePdfSourcePin): ReferencePdfSourcePin => ({ provider, ref, page, sourceDigest })

/** Reached only from a human-approved comparison of the two pinned sources and its marked changes. */
export function ReviewedPdfCarryForward(props: Props) {
  const { projectId, underlays, earlier, later, earlierAnchors, laterAnchors, regions, impact, context } = props
  const port = useEditorHost().data.underlays
  const latest = useRef(props)
  latest.current = props
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const [picked, pick] = useState('')
  const [targetId, selectTarget] = useState('')
  const [note, setNote] = useState('')
  const [draft, setDraft] = useState<Draft>()
  const [checking, setChecking] = useState(false)
  const [sent, setSent] = useState(false)
  const [notice, setNotice] = useState('')
  const exactDigests = [earlier, later].every((p) => REFERENCE_PDF_BYTES_DIGEST.test(p.source.sourceDigest))
  const eligible = impact.rows.filter((r) => r.kind === 'area' && r.status === 'no-marked-overlap')
  const targets = underlays.filter((u) => pdfMatchesReferencePin(u.source, later.source) && isCalibrated(u))
  const confirmed = context.readConfirmed()
  const blocked = context.editBlocked ||
    (!confirmed ? 'Save the current model before reviewing carry-forward.' :
      !exactDigests ? 'Both original PDF digests are required. Preview-only pins cannot carry areas forward.' :
        !eligible.length ? 'No fully checked area is available for carry-forward in this comparison.' :
          !targets.length ? 'Pin and calibrate the later page in the model before reviewing carry-forward.' : '')
  const stale = draft && (!confirmed || confirmed.modelId !== draft.command.expectedModelId || confirmed.revision !== draft.command.expectedRevision)
  const outlines = draft ? draft.row.compoundArea?.regions.map((r) => ({ points: r.points, holes: r.deductions.map((d) => d.points) })) ??
    [{ points: draft.row.points, holes: draft.row.deduction ? [draft.row.deduction.points] : [] }] : []
  const balance = draft?.row.compoundArea ?? draft?.row.deduction
  const deductions = outlines.reduce((total, row) => total + row.holes.length, 0)
  const svgPoints = (points: readonly Vec2[]) => points.map((p) => `${p.x},${later.pageSize.y - p.y}`).join(' ')

  function preview() {
    const snapshot = context.readConfirmed()
    const original = eligible.find((r) => JSON.stringify([r.underlayId, r.measurementId]) === picked)
    const target = snapshot?.elements[targetId]
    if (blocked || !snapshot || !original || target?.kind !== 'drawing_underlay' || !isCalibrated(target)) return
    const command: CarryCommand = {
      type: 'carry_forward_reference_area', expectedModelId: snapshot.modelId, expectedRevision: snapshot.revision,
      fromUnderlayId: original.underlayId, fromMeasurementId: original.measurementId, fromSource: sourcePin(earlier.source),
      underlayId: targetId, measurementId: newElementId('measurement'), toSource: sourcePin(later.source),
      pageSize: later.pageSize, expectedMmPerUnit: target.calibration.mmPerUnit,
      earlierAnchors: [...earlierAnchors], laterAnchors: [...laterAnchors], changedRegions: [...regions], note,
    }
    const result = previewReferenceAreaCarryForward(snapshot, command)
    setNotice(typeof result === 'string' ? result : '')
    setDraft(typeof result === 'string' ? undefined : { command, row: result })
  }

  async function approve(reviewed: Draft) {
    if (blocked || stale || active.current || sent) return
    function stillCurrent() {
      const current = latest.current
      const snapshot = current.context.readConfirmed()
      return !current.context.editBlocked && snapshot && current.projectId === projectId && current.earlier.key === earlier.key &&
        current.later.key === later.key && current.regions === regions && current.earlierAnchors === earlierAnchors && current.laterAnchors === laterAnchors &&
        typeof previewReferenceAreaCarryForward(snapshot, reviewed.command) !== 'string'
    }
    const moved = 'The saved model or comparison changed. Preview the carry-forward again. Nothing was sent.'
    if (!stillCurrent()) { setNotice(moved); return }
    const request = new AbortController()
    active.current = request
    setChecking(true)
    setNotice('')
    try {
      await Promise.all([earlier, later].map((page) => readPinnedPdfRevision(port, projectId, page, request.signal)))
      if (request.signal.aborted) return
      if (!stillCurrent()) { setNotice(moved); return }
      const refusal = latest.current.context.submit(reviewed.command, 'Record reviewed PDF area')
      if (refusal) setNotice(refusal)
      else { setSent(true); setNotice('Reviewed area sent for saving. The earlier measurement stays as it was.') }
    } catch (error) {
      if (!request.signal.aborted) setNotice(`Drawing could not be verified. Nothing was sent. ${error instanceof Error ? error.message : ''}`.trim())
    } finally {
      if (active.current === request) { active.current = null; setChecking(false) }
    }
  }

  return <section aria-label="Review one area to carry forward" className="space-y-2 border-t pt-3">
    <h4 className="text-sm font-medium">Carry one reviewed area to the later drawing</h4>
    <p className="text-xs text-muted-foreground">No marked overlap is not clearance. Inspect every region and deduction on the later page and record why the area is still correct. This makes new evidence, not a change to the original.</p>
    {blocked && <p className="text-sm text-muted-foreground">{blocked}</p>}
    {!draft ? <>
      <div className="flex flex-wrap gap-2">
        <NativeSelect aria-label="Earlier area to carry" value={picked} disabled={Boolean(blocked)} onChange={(e) => pick(e.target.value)}>
          <option value="">Choose an earlier area</option>
          {eligible.map((r) => {
            const key = JSON.stringify([r.underlayId, r.measurementId])
            return <option value={key} key={key}>{r.label} · {r.underlayId}</option>
          })}
        </NativeSelect>
        <NativeSelect aria-label="Later calibrated target" value={targetId} disabled={Boolean(blocked)} onChange={(e) => selectTarget(e.target.value)}>
          <option value="">Choose the calibrated target</option>
          {targets.map((u) => <option value={u.id} key={u.id}>{u.source.name} · page {u.source.page} · {u.id}</option>)}
        </NativeSelect>
      </div>
      <Input aria-label="Why this area is still correct" maxLength={400} value={note} onChange={(e) => setNote(e.target.value)} />
      <Button size="sm" variant="outline" disabled={Boolean(blocked) || !picked || !targetId || !note.trim()} onClick={preview}>Preview carry-forward</Button>
    </> : <>
      <p className="text-sm">{draft.row.label} · saved model revision {draft.command.expectedRevision}</p>
      <p className="break-all text-xs">Earlier {earlier.source.name} · page {earlier.source.page} · {earlier.source.sourceDigest}</p>
      <p className="break-all text-xs">Later {later.source.name} · page {later.source.page} · {later.source.sourceDigest}</p>
      <p className="text-sm">Earlier {formatMeasure(draft.row.carriedFrom.previousQuantity, PROFILE_METRIC_MM)} · Later {formatMeasure(draft.row.quantity, PROFILE_METRIC_MM)}</p>
      {balance ? <p className="text-sm">{outlines.length} {outlines.length === 1 ? 'region' : 'regions'} · {deductions} {deductions === 1 ? 'deduction' : 'deductions'}.
        Gross {formatMeasure(balance.gross, PROFILE_METRIC_MM)} · Net {formatMeasure(draft.row.quantity, PROFILE_METRIC_MM)}.
        {deductions > 0 ? ' Dashed outlines are deductions.' : ''}</p> : null}
      <p className="text-sm">{draft.row.reviewNote}</p>
      <svg role="img" aria-label="Reviewed area on the later drawing" viewBox={`0 0 ${later.pageSize.x} ${later.pageSize.y}`}
        className="block h-auto max-h-[45vh] w-full rounded-md border">
        <image href={later.url} width={later.pageSize.x} height={later.pageSize.y} preserveAspectRatio="none" />
        {outlines.map((r, i) => <g key={i}>
          <polygon points={svgPoints(r.points)} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
          {r.holes.map((d, j) => <polygon key={j} points={svgPoints(d)} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2}
            strokeDasharray="5 3" vectorEffect="non-scaling-stroke" />)}
        </g>)}
      </svg>
      {stale && !sent && <p role="status" className="text-sm">The saved model changed. Preview again before applying.</p>}
      {!sent && <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={Boolean(blocked || stale || checking)} onClick={() => void approve(draft)}>
          {checking ? 'Checking both drawings…' : 'Confirm outline and record new accepted area'}
        </Button>
        <Button size="sm" variant="outline" disabled={checking} onClick={() => { setDraft(undefined); setNotice('') }}>Edit review</Button>
      </div>}
    </>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </section>
}
