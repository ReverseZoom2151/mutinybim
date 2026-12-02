'use client'

import { useEffect, useRef, useState } from 'react'
import type { ModelState, ReferenceMeasurement } from '@permitzip/bim-kernel'
import { NativeSelect } from '@permitzip/bim-ui'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import type { SubmitCommand } from '../views-sheets/types'
import { readReferenceCitation } from '../spaces/reference-citation'
import { exactSavedCitation, nativeHeadingSchedule, previewCitedScheduleHeading, type ScheduleHeadingContext, type ScheduleHeadingPreview } from './cited-schedule-heading'

interface Props {
  readonly model: ModelState
  readonly projectId: string
  readonly underlayId: string
  readonly citation: ReferenceMeasurement
  readonly context: ScheduleHeadingContext
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}

/** Reached from the verified citation view, not from an unverified PDF name or current underlay image. */
export function CitedScheduleHeading(props: Props) {
  const { model, projectId, underlayId, citation, context, editBlocked } = props
  const port = useEditorHost().data.underlays
  const latest = useRef(props)
  latest.current = props
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const [open, setOpen] = useState(false)
  const [column, setColumn] = useState('')
  const [heading, setHeading] = useState('')
  const [preview, setPreview] = useState<ScheduleHeadingPreview>()
  const [checking, setChecking] = useState(false)
  const [notice, setNotice] = useState('')
  const [sent, setSent] = useState(false)

  const saved = context.readConfirmed()
  const schedule = saved?.modelId === model.modelId ? nativeHeadingSchedule(saved, context.viewId) : undefined
  const savedEvidence = saved?.modelId === model.modelId && exactSavedCitation(saved, underlayId, citation)
  const stale = preview && (preview.modelId !== saved?.modelId || preview.revision !== saved.revision ||
    context.viewId !== preview.command.viewId || !savedEvidence)
  const blocked = editBlocked || (!schedule?.columns.length ? 'A saved native table schedule with columns is required.' :
    !savedEvidence ? 'Save the accepted citation before proposing a schedule heading.' : '')

  function dismiss() {
    active.current?.abort()
    active.current = null
    setOpen(false)
    setPreview(undefined)
    setHeading('')
    setColumn('')
    setChecking(false)
    setNotice('')
    setSent(false)
  }

  function checkDraft() {
    const snapshot = context.readConfirmed()
    if (blocked || !snapshot || snapshot.modelId !== model.modelId) return
    const result = previewCitedScheduleHeading(snapshot, context.viewId, underlayId, citation, column, heading)
    setNotice(typeof result === 'string' ? result : '')
    setPreview(typeof result === 'string' ? undefined : result)
  }

  async function approve(draft: ScheduleHeadingPreview) {
    if (blocked || stale || active.current || sent) return
    const check = () => {
      const current = latest.current
      const snapshot = current.context.readConfirmed()
      return !current.editBlocked && snapshot?.modelId === draft.modelId && snapshot.revision === draft.revision &&
        current.model.modelId === draft.modelId && current.projectId === projectId && current.context.viewId === draft.command.viewId &&
        current.underlayId === underlayId && exactSavedCitation(snapshot, underlayId, citation)
    }
    const moved = 'The saved model or citation changed. Preview the heading again. Nothing was sent.'
    if (!check()) { setNotice(moved); return }
    const request = new AbortController()
    active.current = request
    setChecking(true)
    setNotice('')
    try {
      await readReferenceCitation(port, projectId, citation, request.signal)
      if (request.signal.aborted) return
      if (!check()) { setNotice(moved); return }
      const refusal = latest.current.submit(draft.command, 'Change reviewed schedule heading')
      if (refusal) setNotice(refusal)
      else { setSent(true); setNotice('Heading change sent for saving. The schedule will show the result after confirmation.') }
    } catch (error) {
      if (!request.signal.aborted) setNotice(`Source not verified. Nothing was sent. ${error instanceof Error ? error.message : 'The cited page could not be read.'}`)
    } finally {
      if (active.current === request) {
        active.current = null
        setChecking(false)
      }
    }
  }

  return <section aria-label="PDF-cited schedule heading proposal" className="space-y-2 border-t pt-3">
    {!open ? <>
      <Button size="sm" variant="outline" disabled={Boolean(blocked)} onClick={() => setOpen(true)}>Propose schedule heading</Button>
      {blocked && <p className="text-sm text-muted-foreground">{blocked}</p>}
    </> : <>
      <h4 className="text-sm font-medium">Propose one schedule column heading</h4>
      <p className="break-words text-sm">Source: {citation.source.name} · page {citation.source.page} · {citation.source.sourceDigest}</p>
      <p className="text-xs text-muted-foreground">The PDF is a citation only. Choose the column and type the next heading yourself. Preview uses the last saved model.</p>
      {!preview ? <>
        <div className="flex flex-wrap gap-2">
          <NativeSelect aria-label="Schedule column" value={column} onChange={(e) => setColumn(e.target.value)}>
            <option value="">Choose a column</option>
            {schedule?.columns.map((col) => <option key={col.id} value={col.id}>{col.heading ?? 'Default heading'} · {col.id}</option>)}
          </NativeSelect>
          <Input aria-label="Proposed column heading" value={heading} maxLength={60} className="w-full max-w-sm"
            placeholder="Type the new heading" onChange={(e) => setHeading(e.target.value)} />
        </div>
        <Button size="sm" variant="outline" disabled={Boolean(blocked) || !column || !heading.trim()} onClick={checkDraft}>Preview heading change</Button>
      </> : <>
        <p className="text-sm">{preview.scheduleName} · Column {preview.columnId} · Rev {preview.revision}</p>
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <div className="min-w-0 rounded-md border p-2"><dt className="font-medium">Before</dt><dd className="break-words">{preview.before ?? 'Default heading (no override)'}</dd></div>
          <div className="min-w-0 rounded-md border p-2"><dt className="font-medium">After</dt><dd className="break-words">{preview.after}</dd></div>
        </dl>
        {!sent && <>
          {stale && <p role="status" className="text-sm">The saved model or citation changed. Preview again before applying.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={Boolean(blocked || stale || checking)} onClick={() => void approve(preview)}>
              {checking ? 'Checking the citation…' : 'Approve heading change'}
            </Button>
            <Button size="sm" variant="outline" disabled={checking} onClick={() => { setPreview(undefined); setNotice('') }}>Edit proposal</Button>
          </div>
        </>}
      </>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <Button size="sm" variant="ghost" onClick={dismiss}>{sent ? 'Close heading review' : 'Dismiss proposal'}</Button>
    </>}
  </section>
}
