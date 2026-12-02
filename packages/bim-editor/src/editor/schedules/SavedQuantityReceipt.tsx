'use client'

import { useEffect, useRef, useState } from 'react'
import type { ModelState } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { observeSavedQuantitySources, savedQuantityReceipt, savedQuantityReceiptCsv, savedQuantityReceiptJson, type SavedQuantityReceipt } from './saved-quantity-receipt'

type Props = {
  readonly modelId: string
  readonly projectId: string
  readonly readConfirmed?: () => ModelState | null
}
type Draft = { readonly model: ModelState; readonly receipt: SavedQuantityReceipt; readonly json: string }

export function SavedQuantityReceiptPanel(props: Props) {
  const port = useEditorHost().data.underlays
  const latest = useRef(props)
  latest.current = props
  const active = useRef<AbortController | null>(null)
  const [draft, setDraft] = useState<Draft>()
  const [checking, setChecking] = useState(false)
  const [notice, setNotice] = useState('')
  useEffect(() => () => active.current?.abort(), [])

  const confirmed = props.readConfirmed?.()
  const ready = Boolean(confirmed && confirmed.modelId === props.modelId)
  const moved = Boolean(draft && draft.model !== confirmed)

  async function check(format?: 'json' | 'csv') {
    if (active.current) return
    const snapshot = latest.current.readConfirmed?.()
    const { projectId, modelId } = latest.current
    const stillCurrent = () => latest.current.projectId === projectId && latest.current.modelId === modelId && snapshot === latest.current.readConfirmed?.()
    if (!snapshot || snapshot.modelId !== modelId || (format && draft?.model !== snapshot)) {
      setNotice('The complete saved revision is not available or has changed. Check it again before downloading.')
      return
    }
    const controller = new AbortController()
    active.current = controller
    setChecking(true)
    setNotice('')
    try {
      const observed = await observeSavedQuantitySources(port, projectId, snapshot, controller.signal)
      if (controller.signal.aborted) return
      if (!stillCurrent()) {
        setDraft(undefined)
        setNotice('The saved model changed during verification. No receipt was downloaded. Check the saved revision again.')
        return
      }
      const receipt = savedQuantityReceipt(snapshot, observed), json = savedQuantityReceiptJson(receipt)
      if (!format || draft?.json !== json) {
        setDraft({ model: snapshot, receipt, json })
        if (format) setNotice('A source changed or could not be verified. Review the refreshed exclusions before downloading.')
        return
      }
      const data = format === 'json' ? json : savedQuantityReceiptCsv(receipt)
      const url = URL.createObjectURL(new Blob([data], { type: format === 'json' ? 'application/json' : 'text/csv;charset=utf-8' }))
      try {
        const link = document.createElement('a')
        link.href = url
        link.download = `saved-quantity-receipt-r${snapshot.revision}.${format}`
        link.click()
      } finally { window.setTimeout(() => URL.revokeObjectURL(url), 1000) }
    } catch (error) {
      if (!controller.signal.aborted) setNotice(error instanceof Error ? error.message : 'The saved quantity receipt could not be prepared.')
    } finally {
      if (active.current === controller) {
        active.current = null
        if (!controller.signal.aborted) setChecking(false)
      }
    }
  }

  return <section aria-label="Saved revision quantity receipt" className="space-y-3">
    <h3 className="font-medium">Saved revision quantity receipt</h3>
    <p className="text-sm text-muted-foreground">Uses the last acknowledged, complete model revision. Unsaved edits are not included. Native takeoff and verified PDF quantities are separate. A local download is not an issued record.</p>
    {!ready && <p role="status" className="text-sm">A complete saved model is not available. Connect and load the full model before preparing a receipt.</p>}
    {moved && <p role="status" className="text-sm">The reviewed saved revision changed. Prepare it again before downloading.</p>}
    <Button size="sm" variant="outline" disabled={!ready || checking} onClick={() => void check()}>
      {checking ? 'Checking saved revision and sources…' : 'Prepare saved revision receipt'}
    </Button>
    {draft && <>
      <p className="text-sm">Saved Rev {draft.receipt.capture.revision} · {draft.receipt.nativeQuantities.length} native quantity rows · {draft.receipt.acceptedPdfQuantities.length} verified PDF quantities</p>
      <div className="flex flex-wrap gap-1">
        {Object.entries(draft.receipt.excludedCounts).map(([status, count]) => <Badge key={status} variant="secondary">{count} {status} excluded</Badge>)}
      </div>
      {draft.receipt.excludedPdfEvidence.length > 0 && <>
        <p className="text-sm">Excluded PDF records have no quantity in either file.</p>
        <ul className="space-y-1">
          {draft.receipt.excludedPdfEvidence.slice(0, 20).map((row) => <li key={JSON.stringify([row.underlayId, row.measurementId])} className="flex flex-wrap gap-2 rounded-md border p-2 text-sm">
            <span className="break-words">{row.label} · {row.source.name} · page {row.source.page}</span><Badge variant="outline">{row.status}</Badge>
          </li>)}
        </ul>
        {draft.receipt.excludedPdfEvidence.length > 20 && <p className="text-sm">Showing 20 of {draft.receipt.excludedPdfEvidence.length} excluded records. The files list them all.</p>}
      </>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="outline" disabled={!ready || moved || checking} onClick={() => void check('json')}>Download saved receipt (JSON)</Button>
        <Button size="sm" variant="outline" disabled={!ready || moved || checking} onClick={() => void check('csv')}>Download saved receipt (CSV)</Button>
      </div>
    </>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </section>
}
