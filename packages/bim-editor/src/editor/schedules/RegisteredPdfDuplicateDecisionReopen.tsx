'use client'

import { useEffect, useRef, useState } from 'react'
import { Badge, Input } from '@permitzip/bim-ui'
import { useEditorHost } from '@permitzip/bim-editor/host'
import {
  asElementId, readRegisteredPdfDuplicateDecision, reopenRegisteredPdfDuplicateDecision,
  type ModelState, type RegisteredPdfDuplicateDecision,
} from '@permitzip/bim-kernel'
import { observeReferencePage } from '../spaces/reference-pdf'

const MAX_DECISION_BYTES = 16_384

function readLocalFile(file: File): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = reject
    reader.onload = () => {
      try { resolve(JSON.parse(String(reader.result)) as unknown) } catch (error) { reject(error) }
    }
    reader.readAsText(file)
  })
}

const labels = {
  same_scope: 'Same declared scope',
  different_scopes: 'Different declared scopes',
  needs_review: 'Still needs review',
} as const

export function RegisteredPdfDuplicateDecisionReopen({ projectId, modelId, getSavedModel }: {
  readonly projectId: string
  readonly modelId: string
  readonly getSavedModel: () => ModelState | null
}) {
  const underlays = useEditorHost().data.underlays
  const active = useRef<AbortController | null>(null)
  const latest = useRef({ projectId, modelId, getSavedModel })
  latest.current = { projectId, modelId, getSavedModel }
  const [verified, setVerified] = useState<{ snapshot: ModelState; decision: RegisteredPdfDuplicateDecision } | null>(null)
  const [status, setStatus] = useState('')
  useEffect(() => () => active.current?.abort(), [projectId, modelId, underlays])

  async function reopen(file: File) {
    active.current?.abort()
    const controller = new AbortController()
    active.current = controller
    setVerified(null)
    setStatus('')
    try {
      if (file.size > MAX_DECISION_BYTES) throw new Error('This file is too large to be a duplicate decision receipt.')
      const receipt = readRegisteredPdfDuplicateDecision(await readLocalFile(file))
      if (controller.signal.aborted) return
      const snapshot = latest.current.getSavedModel()
      if (!receipt || !snapshot || snapshot.modelId !== modelId || receipt.modelId !== modelId ||
        latest.current.projectId !== projectId || latest.current.modelId !== modelId || snapshot.revision < receipt.reviewedRevision)
        throw new Error('Choose a valid duplicate decision for this saved model.')
      const [a, b] = receipt.input.rows.map((row) => snapshot.elements[asElementId(row.underlayId)])
      if (a?.kind !== 'drawing_underlay' || b?.kind !== 'drawing_underlay' ||
        !a.referenceMeasurements?.some((row) => row.id === receipt.input.rows[0].measurementId) ||
        !b.referenceMeasurements?.some((row) => row.id === receipt.input.rows[1].measurementId))
        throw new Error('Both selected saved measurements must be readable in this model.')
      // Fetch only the original sources already admitted by the active saved model.
      // A file receipt is never an authority for arbitrary asset reads.
      const first = await observeReferencePage(underlays, projectId, a, controller.signal)
      if (controller.signal.aborted) return
      const second = await observeReferencePage(underlays, projectId, b, controller.signal)
      if (controller.signal.aborted) return
      if (latest.current.getSavedModel() !== snapshot || latest.current.projectId !== projectId || latest.current.modelId !== modelId)
        throw new Error('The saved model changed during recheck. Open the receipt again.')
      const result = reopenRegisteredPdfDuplicateDecision(snapshot, receipt, [first, second])
      if (result.kind === 'withheld') throw new Error(result.reason)
      setVerified({ snapshot, decision: result.decision })
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof Error ? error.message : 'The saved decision could not be reopened.')
    }
  }

  const decision = verified?.snapshot === getSavedModel() ? verified.decision : null
  return <section aria-label="Saved PDF duplicate decision" className="space-y-2 rounded-md border p-3">
    <h3 className="font-medium">Reopen a PDF duplicate decision</h3>
    <p className="text-sm text-muted-foreground">Select the locally saved JSON decision from the script review. Both PDF pages are checked again. No amounts, measurements or model records change.</p>
    <Input aria-label="PDF duplicate decision file" type="file" accept=".json,application/json" onChange={(event) => {
      const file = event.currentTarget.files?.[0]
      event.currentTarget.value = ''
      if (file) void reopen(file)
    }} />
    {status && <p role="alert" className="text-sm text-destructive">{status}</p>}
    {verified && !decision && <p className="text-sm">The saved model changed. Reopen this decision to check it again.</p>}
    {decision && <div role="status" className="space-y-1">
      <Badge variant="secondary">{labels[decision.disposition.outcome]}</Badge>
      <p className="text-sm">{decision.disposition.scopeIds[0]} · {decision.disposition.scopeIds[1]}</p>
      <p className="text-sm break-words">{decision.disposition.reason}</p>
      <p className="text-xs text-muted-foreground">Reviewed at saved revision {decision.reviewedRevision}. {decision.geometry === 'different_quantity_kinds'
        ? 'Different quantity kinds were not compared.' : decision.geometry === 'possible_duplicate'
          ? 'Shared geometry is advisory only.' : 'No shared geometry was found in the selected pair.'}</p>
    </div>}
  </section>
}
