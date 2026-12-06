'use client'

import { useMemo, useState } from 'react'
import { Button, NativeSelect } from '@permitzip/bim-ui'
import { formatMeasure, PROFILE_METRIC_MM } from '@permitzip/bim-units'
import type { PdfCarryForwardContext } from './ReviewedPdfCarryForward'
import type { ReviewedImpactPair } from './pdf-revision-impact-set'
import { impactScheduleCells, MAX_SCHEDULE_LINKS, previewScheduleImpact, savedImpactSchedules, type ReviewedScheduleImpact } from './pdf-schedule-impact'

const rowValue = (cell: { readonly rowKey: string; readonly columnId: string; readonly elementId: string }) =>
  JSON.stringify([cell.rowKey, cell.columnId, cell.elementId])

export function PdfScheduleImpactReview({ pairs, saved, links, disabled, onKeep, onRemove }: {
  readonly pairs: readonly ReviewedImpactPair[]
  readonly saved: PdfCarryForwardContext['readConfirmed']
  readonly links: readonly ReviewedScheduleImpact[]
  readonly disabled: boolean
  readonly onKeep: (link: ReviewedScheduleImpact) => void
  readonly onRemove: (link: ReviewedScheduleImpact) => void
}) {
  const model = saved()
  const schedules = useMemo(() => model ? savedImpactSchedules(model) : [], [model])
  const measurements = pairs.flatMap((pair, index) => pair.review.rows.flatMap((row) =>
    row.status === 'fresh-review' ? [{ pair, row, crop: index + 1 }] : []))
  const value = (p: typeof measurements[number]) =>
    JSON.stringify([p.pair.earlier.key, p.pair.later.key, p.row.underlayId, p.row.measurementId])
  const [pickedMeasurement, chooseMeasurement] = useState('')
  const [view, chooseView] = useState('')
  const [row, chooseRow] = useState('')
  const [proposal, setProposal] = useState<ReviewedScheduleImpact>()
  const [notice, setNotice] = useState('')
  const selected = measurements.find((r) => value(r) === pickedMeasurement)
  const choices = useMemo(() => {
    if (!model || !view || !schedules.some((s) => s.id === view)) return { cells: [] }
    try { return { cells: impactScheduleCells(model, view) } }
    catch (error) { return { cells: [], problem: error instanceof Error ? error.message : 'This schedule could not be read.' } }
  }, [model, schedules, view])
  const compatible = choices.cells.filter((c) => c.quantity.kind === selected?.row.kind)
  const cell = compatible.find((c) => rowValue(c) === row)
  const stale = Boolean(proposal && (!model || model.modelId !== proposal.model.id || model.revision !== proposal.model.revision))
  const clear = () => { setProposal(undefined); setNotice('') }

  function preview() {
    const current = saved()
    if (!current || !selected || !cell) return
    try {
      setProposal(previewScheduleImpact(current, selected.pair, {
        earlierKey: selected.pair.earlier.key, laterKey: selected.pair.later.key,
        underlayId: selected.row.underlayId, measurementId: selected.row.measurementId,
        viewId: cell.viewId, rowKey: cell.rowKey, elementId: cell.elementId, columnId: cell.columnId,
      }))
      setNotice('')
    } catch (error) {
      setProposal(undefined)
      setNotice(error instanceof Error ? error.message : 'This saved schedule link could not be previewed.')
    }
  }

  return <section aria-label="Review marked schedule impact" className="space-y-2 border-t pt-3">
    <h4 className="font-medium">Review marked schedule impact</h4>
    <p className="text-sm text-muted-foreground">Choose the native row that depended on this marked measurement. No match is inferred, and the saved quantity is not a new measurement from the later PDF.</p>
    {!model ? <p className="text-sm">Save the model before reviewing schedule impact.</p> :
      !measurements.length ? <p className="text-sm">No kept comparison marks an accepted measurement for fresh review.</p> :
        !schedules.length ? <p className="text-sm">There is no saved itemized schedule with native takeoff quantities.</p> :
          <div className="flex flex-wrap gap-2">
            <NativeSelect aria-label="Marked PDF measurement" disabled={disabled} value={pickedMeasurement} onChange={(e) => { chooseMeasurement(e.target.value); clear() }}>
              <option value="">Choose marked measurement</option>
              {measurements.map((entry) => <option key={value(entry)} value={value(entry)}>{entry.row.label} · pair {entry.crop} · {entry.row.measurementId}</option>)}
            </NativeSelect>
            <NativeSelect aria-label="Saved native schedule" disabled={disabled} value={view} onChange={(e) => { chooseView(e.target.value); chooseRow(''); clear() }}>
              <option value="">Choose saved native schedule</option>
              {schedules.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.id}</option>)}
            </NativeSelect>
            <NativeSelect aria-label="Exact native quantity cell" disabled={disabled || !compatible.length} value={row} onChange={(e) => { chooseRow(e.target.value); clear() }}>
              <option value="">Choose element and quantity</option>
              {compatible.map((c) => <option key={rowValue(c)} value={rowValue(c)}>{c.elementId} · {c.heading} · {formatMeasure(c.quantity, PROFILE_METRIC_MM)}</option>)}
            </NativeSelect>
            <Button size="sm" variant="outline" disabled={disabled || !selected || !cell} onClick={preview}>Preview schedule link</Button>
          </div>}
    {choices.problem && <p role="status" className="text-sm">{choices.problem}</p>}
    {proposal && <div className="space-y-1 text-sm">
      <p>Previously accepted PDF · {proposal.measurement.label} · {formatMeasure(proposal.measurement.quantity, PROFILE_METRIC_MM)}</p>
      <p>Saved native row · {proposal.scheduleCell.elementId} · {proposal.scheduleCell.heading} · {formatMeasure(proposal.scheduleCell.quantity, PROFILE_METRIC_MM)} · revision {proposal.model.revision}</p>
      {stale && <p role="status">The saved revision changed. Preview the link again.</p>}
      <Button size="sm" variant="outline" disabled={disabled || stale || links.length >= MAX_SCHEDULE_LINKS}
        onClick={() => { onKeep(proposal); setProposal(undefined) }}>Keep reviewed schedule link</Button>
    </div>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
    {links.length > 0 && <ul aria-label="Kept schedule links" className="space-y-1 text-sm">
      {links.map((link, index) => <li key={JSON.stringify([link.locator.earlierKey, link.locator.underlayId, link.locator.measurementId])}>
        <span>{link.measurement.label} → {link.scheduleCell.elementId} · {link.scheduleCell.heading} · needs fresh review </span>
        <Button size="sm" variant="outline" disabled={disabled} onClick={() => onRemove(link)}>Remove schedule link {index + 1}</Button>
      </li>)}
    </ul>}
  </section>
}
