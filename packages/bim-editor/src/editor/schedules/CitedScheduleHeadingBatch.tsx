'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { referenceMeasurementStatus, type DrawingUnderlay } from '@permitzip/bim-kernel'
import { NativeSelect } from '@permitzip/bim-ui'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import type { SubmitCommand } from '../views-sheets/types'
import { readReferenceCitation } from '../spaces/reference-citation'
import {
  exactSavedCitation, MAX_CITED_HEADING_MAPPINGS, nativeHeadingSchedule, previewCitedHeadingBatch,
  type CitedHeadingBatchPreview, type CitedHeadingMapping, type ScheduleHeadingContext,
} from './cited-schedule-heading'

export function CitedScheduleHeadingBatch(props: {
  readonly context: ScheduleHeadingContext
  readonly projectId: string
  readonly modelId: string
  readonly underlays: readonly DrawingUnderlay[]
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}) {
  const { context, projectId, modelId, underlays, editBlocked } = props
  const port = useEditorHost().data.underlays
  const latest = useRef(props)
  latest.current = props
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const [open, setOpen] = useState(false)
  const [source, setSource] = useState('')
  const [column, setColumn] = useState('')
  const [heading, setHeading] = useState('')
  const [rows, setRows] = useState<readonly CitedHeadingMapping[]>([])
  const [preview, setPreview] = useState<CitedHeadingBatchPreview>()
  const [checking, setChecking] = useState(false)
  const [sent, setSent] = useState(false)
  const [notice, setNotice] = useState('')
  const saved = context.readConfirmed()
  const schedule = saved?.modelId === modelId ? nativeHeadingSchedule(saved, context.viewId) : undefined
  const sources = useMemo(() => open && saved?.modelId === modelId ? underlays.flatMap(({ id }) => {
    const underlay = saved.elements[id]
    return underlay?.kind === 'drawing_underlay' && !('deleted' in underlay && underlay.deleted) && underlay.source.format === 'pdf' ?
      (underlay.referenceMeasurements ?? []).filter((c) => referenceMeasurementStatus(underlay, c, c.source.sourceDigest) === 'accepted').map((citation) => ({
        key: JSON.stringify([id, citation.id]), underlayId: id, citation,
      })) : []
  }) : [], [open, saved, modelId, underlays])
  const chosen = sources.find((choice) => choice.key === source)
  const blocked = Boolean(editBlocked || !schedule?.columns.length)
  const stale = Boolean(preview && (saved?.modelId !== preview.modelId || saved.revision !== preview.revision ||
    context.viewId !== preview.command.viewId || preview.rows.some((row) => !exactSavedCitation(saved, row.underlayId, row.citation))))

  function addMapping() {
    if (!chosen || !column || !heading.trim() || rows.length >= MAX_CITED_HEADING_MAPPINGS || rows.some((row) => row.columnId === column)) return
    setRows([...rows, { underlayId: chosen.underlayId, citation: chosen.citation, columnId: column, heading }])
    setColumn('')
    setHeading('')
    setNotice('')
  }

  function review() {
    const snapshot = context.readConfirmed()
    if (blocked || !snapshot || snapshot.modelId !== modelId) return
    const result = previewCitedHeadingBatch(snapshot, context.viewId, rows)
    setNotice(typeof result === 'string' ? result : '')
    setPreview(typeof result === 'string' ? undefined : result)
  }

  function reset() {
    active.current?.abort()
    active.current = null
    setOpen(false)
    setSource('')
    setRows([])
    setColumn('')
    setHeading('')
    setPreview(undefined)
    setChecking(false)
    setNotice('')
    setSent(false)
  }

  async function approve(draft: CitedHeadingBatchPreview) {
    if (active.current || blocked || stale || sent) return
    const stillCurrent = () => {
      const current = latest.current
      const snapshot = current.context.readConfirmed()
      return !current.editBlocked && current.projectId === projectId && current.modelId === modelId &&
        current.context.viewId === draft.command.viewId && snapshot?.modelId === draft.modelId &&
        snapshot.revision === draft.revision && draft.rows.every((row) => exactSavedCitation(snapshot, row.underlayId, row.citation))
    }
    const changed = 'The saved model or a selected citation changed. Review the current batch before applying. Nothing was sent.'
    if (!stillCurrent()) { setNotice(changed); return }
    const request = new AbortController()
    active.current = request
    setChecking(true)
    setNotice('')
    try {
      for (const { citation } of draft.rows) {
        await readReferenceCitation(port, projectId, citation, request.signal)
        if (request.signal.aborted) return
        if (!stillCurrent()) { setNotice(changed); return }
      }
      const refusal = latest.current.submit(draft.command, 'Change reviewed schedule headings')
      if (refusal) setNotice(refusal)
      else { setSent(true); setNotice('Batch sent for saving. The schedule will show the result after confirmation.') }
    } catch (error) {
      if (!request.signal.aborted) setNotice(`A selected source was not verified. Nothing was sent. ${error instanceof Error ? error.message : ''}`)
    } finally {
      if (active.current === request) {
        active.current = null
        setChecking(false)
      }
    }
  }

  return <section aria-label="PDF-cited schedule heading batch" className="space-y-2 border-b pb-3">
    {!open ? <Button size="sm" variant="outline" disabled={blocked} onClick={() => setOpen(true)}>Propose headings from PDF pages</Button> : <>
      <h4 className="text-sm font-medium">Review selected schedule headings</h4>
      <p className="text-xs text-muted-foreground">Select an accepted citation for each mapping. The PDF supplies evidence only. No text is inferred and no new columns are added.</p>
      {!preview ? <>
        <div className="flex flex-wrap gap-2">
          <NativeSelect aria-label="Batch PDF citation" value={source} onChange={(e) => setSource(e.target.value)}>
            <option value="">Choose an accepted PDF citation</option>
            {sources.map(({ key, citation }) => <option key={key} value={key}>{citation.source.name} · page {citation.source.page} · {citation.label}</option>)}
          </NativeSelect>
          <NativeSelect aria-label="Batch schedule column" value={column} onChange={(e) => setColumn(e.target.value)}>
            <option value="">Choose a schedule column</option>
            {schedule?.columns.filter((col) => !rows.some((row) => row.columnId === col.id)).map((col) =>
              <option key={col.id} value={col.id}>{col.heading ?? 'Default heading'} · {col.id}</option>)}
          </NativeSelect>
          <Input aria-label="Batch column heading" maxLength={60} value={heading} onChange={(e) => setHeading(e.target.value)} />
          <Button size="sm" variant="outline" disabled={!chosen || !column || !heading.trim() || rows.length >= MAX_CITED_HEADING_MAPPINGS} onClick={addMapping}>Add heading mapping</Button>
        </div>
        <ul className="space-y-1">
          {rows.map((row) => <li key={row.columnId} className="text-sm">
            {row.columnId}: {row.heading} · {row.citation.source.name} page {row.citation.source.page}
            <Button size="sm" variant="ghost" aria-label={`Remove mapping for ${row.columnId}`} onClick={() => setRows(rows.filter(({ columnId }) => columnId !== row.columnId))}>Remove</Button>
          </li>)}
        </ul>
        <Button size="sm" variant="outline" disabled={blocked || !rows.length} onClick={review}>Preview heading batch</Button>
      </> : <>
        <p className="text-sm">{preview.scheduleName} · Rev {preview.revision}</p>
        <ul aria-label="Reviewed heading changes" className="space-y-1">
          {preview.rows.map((row) => <li key={row.columnId} className="break-words text-sm">
            {row.columnId}: {row.before ?? 'Default heading'} → {row.heading} · {row.citation.source.name} page {row.citation.source.page} · {row.citation.source.sourceDigest}
          </li>)}
        </ul>
        {stale && <p role="status" className="text-sm">The saved model or a citation changed. Preview the batch again.</p>}
        {!sent && <div className="flex gap-2">
          <Button size="sm" disabled={blocked || stale || checking} onClick={() => void approve(preview)}>{checking ? 'Checking selected sources…' : 'Approve heading batch'}</Button>
          <Button size="sm" variant="outline" disabled={checking} onClick={() => { setPreview(undefined); setNotice('') }}>Edit mappings</Button>
        </div>}
      </>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <Button size="sm" variant="ghost" onClick={reset}>Close heading batch</Button>
    </>}
  </section>
}
