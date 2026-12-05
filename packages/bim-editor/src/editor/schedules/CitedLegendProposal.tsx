'use client'

import { useEffect, useRef, useState } from 'react'
import { Button, Input, NativeSelect } from '@permitzip/bim-ui'
import type { ModelState, ReferenceMeasurement } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import type { SubmitCommand } from '../views-sheets/types'
import { readReferenceCitation } from '../spaces/reference-citation'
import { exactSavedCitation } from './cited-schedule-heading'
import { previewCitedLegend, savedLegends, type LegendPreview } from './cited-legend'

interface Props {
  readonly model: ModelState
  readonly readConfirmed: () => ModelState | null
  readonly projectId: string
  readonly underlayId: string
  readonly citation: ReferenceMeasurement
  readonly submit: SubmitCommand
  readonly editBlocked: string | null
}

function Summary({ value, label }: { readonly value: LegendPreview['before']; readonly label: string }) {
  const lines = value.text.split('\n').filter(Boolean)
  const [expanded, setExpanded] = useState(false)
  return <section aria-label={label} className="min-w-0 space-y-1 rounded-md border p-2 text-sm">
    <h5 className="font-medium">{label}</h5>
    <p className="break-words">{value.title}</p>
    <p>Quantities {value.showQuantities ? 'shown' : 'hidden'}</p>
    {lines.length > 0 && <ul className="max-h-60 space-y-1 overflow-y-auto break-words">
      {(expanded ? lines : lines.slice(0, 12)).map((text, i) => <li key={i}>{text}</li>)}
    </ul>}
    {lines.length > 12 && <Button size="sm" variant="outline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      {expanded ? 'Show first 12 lines' : `Show all ${lines.length} legend lines`}
    </Button>}
  </section>
}

export function CitedLegendProposal(props: Props) {
  const { model, readConfirmed, projectId, underlayId, citation, editBlocked } = props
  const port = useEditorHost().data.underlays
  const latest = useRef(props)
  latest.current = props
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const saved = readConfirmed()
  const evidence = Boolean(saved?.modelId === model.modelId && exactSavedCitation(saved, underlayId, citation))
  const [open, setOpen] = useState(false)
  const [itemId, setItemId] = useState('')
  const [title, setTitle] = useState('')
  const [quantities, setQuantities] = useState(false)
  const [preview, setPreview] = useState<LegendPreview>()
  const [notice, setNotice] = useState('')
  const [checking, setChecking] = useState(false)
  const [sent, setSent] = useState(false)
  const legends = saved?.modelId === model.modelId ? savedLegends(saved) : []
  const blocked = editBlocked || (!evidence ? 'Save the accepted citation before proposing a legend change.' :
    legends.length === 0 ? 'This model has no saved live legends on sheets.' : '')
  const stale = Boolean(preview && (saved?.revision !== preview.command.expectedRevision || model.modelId !== preview.command.expectedModelId || !evidence))

  function dismiss() {
    active.current?.abort()
    active.current = null
    setOpen(false)
    setPreview(undefined)
    setNotice('')
    setChecking(false)
    setSent(false)
    setItemId('')
    setTitle('')
    setQuantities(false)
  }

  function inspect() {
    const snapshot = readConfirmed()
    if (blocked || !snapshot || snapshot.modelId !== model.modelId) return
    const result = previewCitedLegend(snapshot, underlayId, citation, itemId, title, quantities)
    setNotice(typeof result === 'string' ? result : '')
    setPreview(typeof result === 'string' ? undefined : result)
  }

  async function approve(draft: LegendPreview) {
    if (blocked || stale || active.current || sent) return
    const stillCurrent = () => {
      const current = latest.current
      const snapshot = current.readConfirmed()
      return !current.editBlocked && snapshot?.modelId === draft.command.expectedModelId && snapshot.revision === draft.command.expectedRevision &&
        current.model.modelId === draft.command.expectedModelId && current.projectId === projectId && current.underlayId === underlayId &&
        current.citation.id === citation.id && current.citation.source.sourceDigest === citation.source.sourceDigest &&
        exactSavedCitation(snapshot, underlayId, citation) && exactSavedCitation(snapshot, underlayId, current.citation)
    }
    const moved = 'The saved model or citation changed. Preview the legend again. Nothing was sent.'
    if (!stillCurrent()) { setNotice(moved); return }
    const request = new AbortController()
    active.current = request
    setChecking(true)
    setNotice('')
    try {
      await readReferenceCitation(port, projectId, citation, request.signal)
      if (request.signal.aborted) return
      if (!stillCurrent()) { setNotice(moved); return }
      const refusal = latest.current.submit(draft.command, 'Change reviewed live legend')
      if (refusal) setNotice(refusal)
      else { setSent(true); setNotice('Legend change sent for saving. Check the saved sheet for confirmation.') }
    } catch (error) {
      if (!request.signal.aborted) setNotice(`Source not verified. Nothing was sent. ${error instanceof Error ? error.message : 'The cited page could not be read.'}`)
    } finally {
      if (active.current === request) {
        active.current = null
        setChecking(false)
      }
    }
  }

  return <section aria-label="PDF-cited live legend proposal" className="space-y-2 border-t pt-3">
    {!open ? <>
      <Button size="sm" variant="outline" disabled={Boolean(blocked)} onClick={() => setOpen(true)}>Propose live legend change</Button>
      {blocked && <p className="text-sm text-muted-foreground">{blocked}</p>}
    </> : <>
      <h4 className="text-sm font-medium">Review one live legend</h4>
      <p className="break-words text-sm">Source: {citation.source.name} · page {citation.source.page} · {citation.source.sourceDigest}</p>
      <p className="text-xs text-muted-foreground">Choose the legend and settings yourself. The PDF supplies evidence, not data. Approval changes the live definition wherever it is shown.</p>
      {!preview ? <>
        <div className="flex flex-wrap gap-2">
          <NativeSelect aria-label="Saved live legend" value={itemId} onChange={(e) => {
            const ref = legends.find((r) => r.blockId === e.target.value)
            setItemId(e.target.value)
            setTitle(ref ? ref.title?.trim() || 'LEGEND' : '')
            setQuantities(ref?.spec.table?.kind === 'legend' && ref.spec.table.showQuantities === true)
          }}>
            <option value="">Choose a live legend</option>
            {legends.map((ref) => <option key={ref.blockId} value={ref.blockId}>{ref.sheetNumber} · {ref.title?.trim() || 'LEGEND'} · {ref.blockId}</option>)}
          </NativeSelect>
          <Input aria-label="Proposed legend title" value={title} maxLength={120} className="w-full max-w-sm" onChange={(e) => setTitle(e.target.value)} />
          <NativeSelect aria-label="Legend quantities" value={quantities ? 'show' : 'hide'} onChange={(e) => setQuantities(e.target.value === 'show')}>
            <option value="hide">Hide quantities</option><option value="show">Show quantities</option>
          </NativeSelect>
        </div>
        <Button size="sm" variant="outline" disabled={Boolean(blocked) || !itemId || !title.trim()} onClick={inspect}>Preview legend change</Button>
      </> : <>
        <p className="break-words text-sm">{preview.sheet} · {preview.command.itemId} · Rev {preview.command.expectedRevision}</p>
        <div className="grid gap-2 sm:grid-cols-2"><Summary value={preview.before} label="Before" /><Summary value={preview.after} label="After" /></div>
        {!sent && <>
          {stale && <p role="status" className="text-sm">The saved model or citation changed. Preview again before applying.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={Boolean(blocked || stale || checking)} onClick={() => void approve(preview)}>
              {checking ? 'Checking the citation…' : 'Approve legend change'}
            </Button>
            <Button size="sm" variant="outline" disabled={checking} onClick={() => { setPreview(undefined); setNotice('') }}>Edit legend proposal</Button>
          </div>
        </>}
      </>}
      {notice && <p role="status" className="text-sm">{notice}</p>}
      <Button size="sm" variant="ghost" onClick={dismiss}>{sent ? 'Close legend review' : 'Dismiss legend proposal'}</Button>
    </>}
  </section>
}
