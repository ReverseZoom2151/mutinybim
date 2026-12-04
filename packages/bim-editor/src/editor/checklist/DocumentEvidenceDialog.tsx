// SPDX-License-Identifier: Apache-2.0
'use client'

import { useEffect, useRef, useState } from 'react'
import { documentLocatorWords, type DocumentEvidenceAnchor } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Badge, Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Field, Input, Label } from '@permitzip/bim-ui'
import { usePortalContainer } from '../../ui/overlay-boundary'
import { openDocumentEvidence, type OpenDocumentEvidence } from './open-document-evidence'

export type EvidenceRead = 'verified' | 'unreadable'

interface DocumentEvidenceDialogProps {
  readonly anchor: DocumentEvidenceAnchor
  readonly onClose: () => void
  readonly onRead: (status: EvidenceRead) => void
}

export function DocumentEvidenceDialog({ anchor, onClose, onRead }: DocumentEvidenceDialogProps) {
  const portal = usePortalContainer()
  const generation = useRef(0)
  const [preview, setPreview] = useState<OpenDocumentEvidence | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => () => { generation.current++ }, [])

  async function open(file: File) {
    const request = ++generation.current
    setPreview(null); setBusy(true); setError(null)
    try {
      const read = await openDocumentEvidence(anchor, file)
      if (request !== generation.current) return
      setPreview(read)
      onRead('verified')
    } catch (failure) {
      if (request !== generation.current) return
      setError(failure instanceof Error ? failure.message : 'The exact local source could not be opened.')
      onRead('unreadable')
    } finally { if (request === generation.current) setBusy(false) }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent container={portal} className="max-h-[92vh] overflow-auto sm:max-w-3xl" data-testid="exact-evidence-dialog">
        <DialogHeader>
          <DialogTitle>Open exact source evidence</DialogTitle>
          <DialogDescription>Choose your local copy of this exact revision. The bytes are checked before the selected region or cells are shown. Nothing is uploaded or saved.</DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <p className="break-all font-medium">{anchor.assetRef} · {documentLocatorWords(anchor)}</p>
          {anchor.revisionLabel ? <Badge variant="outline">Source revision {anchor.revisionLabel}</Badge> : null}
          <p className="break-all font-mono text-xs text-(--mutiny-muted)">{anchor.digest}</p>
          {anchor.reading === 'ocr_pending' ? <p>This anchor is an OCR proposal. Opening the bytes does not confirm the proposed reading.</p> : null}
        </div>
        <Field>
          <Label htmlFor="exact-evidence-file">Exact local source</Label>
          <Input id="exact-evidence-file" type="file" accept=".pdf,.xlsx,.csv,.png,.jpg,.jpeg" disabled={busy}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (file) void open(file)
            }} />
        </Field>
        {busy ? <p role="status">Checking exact bytes…</p> : null}
        {error ? <Alert variant="destructive"><AlertDescription>Unreadable. {error}</AlertDescription></Alert> : null}
        {preview ? <p role="status" data-testid="exact-evidence-verified">Exact bytes verified. This does not accept a claim.</p> : null}
        {preview?.kind === 'picture' ? <img alt="Only the cited area of the exact source" data-testid="exact-evidence-picture"
          src={preview.url} width={preview.width} height={preview.height} className="h-auto max-w-full border" /> : null}
        {preview?.kind === 'cells' ? <div className="max-h-64 overflow-auto">
          <table aria-label="Only the cited cells" className="w-full border-separate text-left text-sm">
            <thead><tr><th scope="col">Cell</th><th scope="col">Stored value</th></tr></thead>
            <tbody>{preview.selected.map(cell => <tr key={cell.address}>
              <th scope="row" className="p-1 font-mono">{cell.address}</th>
              <td className="p-1 whitespace-pre-wrap break-all">{cell.text || 'Blank'}{cell.storedFormulaResult ? <Badge variant="outline" className="ml-2">Stored formula result</Badge> : null}</td>
            </tr>)}</tbody>
          </table>
          <p className="mt-2 text-xs text-(--mutiny-muted)">{preview.source === 'CSV' ? 'CSV is one logical sheet.' : 'Worksheet formatting is not shown.'} Formulas are not run.</p>
        </div> : null}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close source</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
