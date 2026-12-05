'use client'

import { useEffect, useRef, useState } from 'react'
import type { Vec2 } from '@permitzip/bim-kernel'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { readLocalPdfVector, type VectorTraceSuggestion } from './local-pdf-vector'
import { hasOriginalPdfPin, type LocalPdfPin } from './verified-local-pdf'

export function vectorTraceMatchesPreview(trace: Pick<VectorTraceSuggestion, 'pin' | 'pageSize'>, pin: LocalPdfPin, size?: Vec2): boolean {
  return Boolean(size && trace.pin.ref === pin.ref && trace.pin.page === pin.page && trace.pin.digest === pin.digest &&
    trace.pageSize.x === size.x && trace.pageSize.y === size.y)
}

export function LocalPdfVectorTrace({ pin, verifiedPreviewSize, canUse, onLocate, onUse }: {
  readonly pin: LocalPdfPin
  readonly verifiedPreviewSize?: Vec2
  readonly canUse: boolean
  readonly onLocate: (trace?: VectorTraceSuggestion) => void
  readonly onUse: (trace: VectorTraceSuggestion) => void
}) {
  const active = useRef<AbortController | null>(null)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState<Awaited<ReturnType<typeof readLocalPdfVector>> | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const supported = hasOriginalPdfPin(pin)
  const suggestion = result?.coverage === 'suggestion' ? result : null
  const matchingPreview = suggestion && vectorTraceMatchesPreview(suggestion, pin, verifiedPreviewSize)
  const manyPoints = Boolean(suggestion && suggestion.points.length > 2)
  function clear() {
    active.current?.abort()
    setReading(false)
    setResult(null)
    onLocate(undefined)
  }
  async function read(file: File) {
    clear()
    const request = new AbortController()
    active.current = request
    setReading(true)
    try {
      const readback = await readLocalPdfVector(file, pin, request.signal)
      if (!request.signal.aborted) setResult(readback)
    } catch {
      if (!request.signal.aborted) setResult({ coverage: 'not-read', reason: 'The selected PDF page could not be checked in this browser.' })
    } finally {
      if (!request.signal.aborted) setReading(false)
    }
  }

  return <section aria-label="Local PDF vector trace" className="space-y-2 border-t pt-3">
    <h3 className="text-sm font-medium">Check for one PDF vector trace</h3>
    <p className="text-xs text-muted-foreground">Choose the original pinned PDF from this device. The check only suggests one open path of connected straight segments. It does not recognize symbols, text or scans, or save quantities.</p>
    {!supported ? <p className="text-sm"><Badge variant="secondary">Not checked</Badge> A verified original PDF hash is required.</p> : <>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Original pinned PDF for vector trace" type="file" accept=".pdf,application/pdf" className="max-w-sm" onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void read(file)
        }} />
        {(reading || result) && <Button size="sm" variant="ghost" onClick={clear}>{reading ? 'Cancel vector check' : 'Clear local trace'}</Button>}
      </div>
      {reading ? <p role="status" className="text-sm">Verifying the local original and checking page {pin.page}…</p>
        : !result ? <p className="text-sm"><Badge variant="secondary">Not checked</Badge> No local PDF selected.</p> : null}
      {result && result.coverage !== 'suggestion' &&
        <p role="status" className="text-sm"><Badge variant="secondary">{result.coverage === 'no-suggestion' ? 'No trace suggested' :
          result.coverage === 'ambiguous' ? 'Ambiguous · no trace suggested' : 'Not checked'}</Badge> {result.reason}</p>}
      {suggestion && <div className="space-y-2 rounded-md border p-2 text-sm">
        <p><Badge variant="outline">Vector suggestion · not recorded</Badge></p>
        <p className="break-words">{suggestion.pin.name} · page {suggestion.pin.page} · {suggestion.pin.digest}</p>
        <p className="break-words text-xs text-muted-foreground">{manyPoints ? `One open path of ${suggestion.points.length - 1} straight segments` : 'A single straight stroke'}.
          {' '}{suggestion.points.map(({ x, y }) => `(${x.toFixed(2)}, ${y.toFixed(2)})`).join(' → ')} in PDF points from the lower left. Check what it represents before using it.</p>
        {matchingPreview ? <>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={() => onLocate(suggestion)}>Show trace on verified page</Button>
            <Button size="sm" variant="outline" onClick={() => onUse(suggestion)} disabled={!canUse}>{manyPoints
              ? `Use ${suggestion.points.length} trace points in length draft` : 'Use endpoints in length draft'}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{canUse
            ? 'The points only fill the draft. Record it for review and accept it separately.'
            : 'A verified, calibrated editable page and an empty draft are required to use these points.'}</p>
        </> : <p className="text-xs text-muted-foreground">No matching verified preview is available. The suggestion cannot be overlaid or used.</p>}
      </div>}
    </>}
  </section>
}
