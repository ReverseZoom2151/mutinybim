'use client'

import { useEffect, useRef, useState } from 'react'
import { MAX_QUANTITY_CSV_BYTES, stageQuantityCsv, type SuppliedQuantityCsv } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Badge, Button, Input } from '@permitzip/bim-ui'
import { measureIn } from '@permitzip/bim-units'

export async function readSuppliedQuantityCsv(file: Pick<File, 'name' | 'size' | 'arrayBuffer'>): Promise<SuppliedQuantityCsv> {
  if (!file.size || file.size > MAX_QUANTITY_CSV_BYTES) throw new Error('Choose a nonempty UTF-8 CSV no larger than 256 KiB.')
  if (!globalThis.crypto?.subtle) throw new Error('This browser cannot verify a local CSV hash here.')
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size) throw new Error('The local CSV changed while being read. Choose it again.')
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const digest = 'sha256:' + Array.from(hash, (byte) => byte.toString(16).padStart(2, '0')).join('')
  let text: string
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('The file is not readable as a UTF-8 CSV.') }
  return stageQuantityCsv(text, { name: file.name, digest })
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 })

export function SuppliedQuantityCsvPreview({ included, disabled, onInclude }: {
  readonly included: SuppliedQuantityCsv | undefined
  readonly disabled: boolean
  readonly onInclude: (value: SuppliedQuantityCsv | undefined) => void
}) {
  const [candidate, setCandidate] = useState<SuppliedQuantityCsv | undefined>(included)
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const read = async (file: File) => {
    const request = ++generation.current
    setLoading(true)
    setCandidate(undefined)
    setError(undefined)
    onInclude(undefined)
    try {
      const next = await readSuppliedQuantityCsv(file)
      if (request === generation.current) setCandidate(next)
    } catch (problem) {
      if (request === generation.current) setError(problem instanceof Error ? problem.message : 'This local CSV could not be read.')
    } finally { if (request === generation.current) setLoading(false) }
  }
  return (
    <section className="space-y-2 rounded-md border p-3" aria-label="Supplied CSV evidence">
      <h3 className="text-sm font-medium">Stage supplied CSV quantities</h3>
      <p className="text-xs text-muted-foreground">Use label, kind, quantity, unit, with optional markup_note as the final column. The file stays local. These are supplied rows and notes, not measured geometry or model totals.</p>
      <Input type="file" accept=".csv,text/csv" aria-label="Choose local quantity CSV" disabled={disabled} onChange={(e) => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) void read(file)
      }} />
      {loading && <p role="status" className="text-xs">Checking CSV rows…</p>}
      {error && <Alert role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
      {candidate && <div className="space-y-2" data-testid="staged-quantity-csv">
        <p className="break-words text-sm">{candidate.source.name} · {candidate.rows.length} supplied · {candidate.excluded.length} excluded</p>
        <Badge variant="secondary">{included === candidate ? 'Included as evidence only' : 'Not included yet'}</Badge>
        <ul className="max-h-44 space-y-1 overflow-y-auto text-xs">
          {candidate.rows.slice(0, 20).map((row) => <li key={row.line} className="break-words">Line {row.line} · {row.label} · {number.format(measureIn(row.quantity, row.sourceUnit))} {row.sourceUnit}{row.markupNote ? ` · Note: ${row.markupNote}` : ''}</li>)}
          {candidate.excluded.slice(0, 10).map((row) => <li key={`excluded-${row.line}`}>Line {row.line} excluded · {row.reason}</li>)}
        </ul>
        {(candidate.rows.length > 20 || candidate.excluded.length > 10) && <p className="text-xs text-muted-foreground">Preview shows the first 20 supplied and 10 excluded rows. The working JSON keeps the complete staging result.</p>}
        <Button size="sm" variant="outline" disabled={disabled || candidate.rows.length === 0} onClick={() => onInclude(included === candidate ? undefined : candidate)}>
          {included === candidate ? 'Remove CSV evidence' : 'Include CSV evidence in snapshot'}
        </Button>
      </div>}
    </section>
  )
}
