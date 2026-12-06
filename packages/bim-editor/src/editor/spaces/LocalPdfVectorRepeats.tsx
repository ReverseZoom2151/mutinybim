'use client'

import { useEffect, useRef, useState } from 'react'
import type { Vec2 } from '@permitzip/bim-kernel'
import { NativeSelect } from '@permitzip/bim-ui'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { readLocalPdfStrokes } from './local-pdf-vector'
import { repeatVectorExemplar, vectorExemplars, type RepeatedVectorMarks } from './local-pdf-repeats'
import { vectorTraceMatchesPreview } from './LocalPdfVectorTrace'
import { hasOriginalPdfPin, type LocalPdfPin } from './verified-local-pdf'

export function LocalPdfVectorRepeats({ pin, verifiedPreviewSize, canUse, onLocate, onUse }: {
  readonly pin: LocalPdfPin
  readonly verifiedPreviewSize?: Vec2
  readonly canUse: boolean
  readonly onLocate: (marks?: RepeatedVectorMarks) => void
  readonly onUse: (marks: RepeatedVectorMarks) => void
}) {
  const [reading, setReading] = useState(false)
  const [scan, setScan] = useState<Awaited<ReturnType<typeof readLocalPdfStrokes>> | null>(null)
  const [selection, setSelection] = useState(0)
  const [allowTurns, setAllowTurns] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  const source = scan?.coverage === 'strokes' ? scan : undefined
  const matchesPreview = Boolean(source && vectorTraceMatchesPreview(source, pin, verifiedPreviewSize))
  const examples = source ? vectorExemplars(source) : []
  const repeat = source && selection ? repeatVectorExemplar(source, selection, allowTurns ? 'right-angle-rotations' : 'translations') : undefined
  function clear() {
    active.current?.abort()
    setReading(false)
    setScan(null)
    setSelection(0)
    setAllowTurns(false)
    onLocate(undefined)
  }
  async function read(file: File) {
    clear()
    const request = new AbortController()
    active.current = request
    setReading(true)
    try {
      const readback = await readLocalPdfStrokes(file, pin, request.signal)
      if (!request.signal.aborted) setScan(readback)
    } catch {
      if (!request.signal.aborted) setScan({ coverage: 'not-read', reason: 'The selected PDF page could not be checked in this browser.' })
    } finally {
      if (!request.signal.aborted) setReading(false)
    }
  }

  return <section aria-label="Repeated PDF vector marks" className="space-y-2 border-t pt-3">
    <h3 className="text-sm font-medium">Match one PDF vector exemplar</h3>
    <p className="text-xs text-muted-foreground">Choose a bent stroke on the exact pinned page. Identical translations are checked by default. You can opt into exact right-angle rotations without changing scale or mirroring. This does not name a symbol or count objects automatically.</p>
    {hasOriginalPdfPin(pin) ? <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Original pinned PDF for repeated vector marks" type="file" accept=".pdf,application/pdf" className="max-w-sm" onChange={(event) => {
        const file = event.currentTarget.files?.[0]
        event.currentTarget.value = ''
        if (file) void read(file)
      }} />
      {(reading || scan) && <Button size="sm" variant="ghost" onClick={clear}>{reading ? 'Cancel mark check' : 'Clear local marks'}</Button>}
    </div> : <div className="text-sm"><Badge variant="secondary">Not checked</Badge> A verified original PDF hash is required.</div>}
    {reading && <p role="status" className="text-sm">Checking the local original on page {pin.page}…</p>}
    {scan && scan.coverage !== 'strokes' && <div role="status" className="text-sm"><Badge variant="secondary">Not checked</Badge> {scan.reason}</div>}
    {source && !examples.length && <p role="status" className="text-sm">No bent open stroke could be used as an exemplar.</p>}
    {source && examples.length > 0 && <>
      <NativeSelect aria-label="Vector exemplar" value={selection} disabled={!matchesPreview} onChange={(event) => { setSelection(Number(event.target.value)); onLocate(undefined) }}>
        <option value={0}>Choose an exemplar</option>
        {examples.map(({ stroke, point, points }) => <option key={stroke} value={stroke}>
          Stroke {stroke} · ({point.x.toFixed(2)}, {point.y.toFixed(2)}) pt · {points.length} vertices
        </option>)}
      </NativeSelect>
      <Button size="sm" variant="outline" aria-pressed={allowTurns} disabled={!matchesPreview}
        onClick={() => { setAllowTurns(!allowTurns); onLocate(undefined) }}>Include right-angle rotations</Button>
      {!matchesPreview && <p className="text-xs text-muted-foreground">No matching verified preview is available.</p>}
      {repeat && repeat.status !== 'matches' && <div role="status" className="text-sm"><Badge variant="secondary">
        {repeat.status === 'ambiguous' ? 'Ambiguous · no count suggested' : 'No repeats suggested'}</Badge> {repeat.reason}</div>}
      {repeat?.status === 'matches' && <div className="space-y-2 rounded-md border p-2 text-sm">
        <p role="status">{repeat.marks.matches.length} exact {allowTurns ? 'translated or right-angle rotated' : 'translated'} marks, including the exemplar. Verify what they represent on this page.</p>
        {allowTurns && <ul aria-label="Exact matching orientations" className="space-y-1">
          {repeat.marks.matches.map(({ stroke, rotations }) => <li key={stroke}>
            Stroke {stroke}: {rotations.map((angle) => angle === 0 ? 'translation' : `${angle} degrees`).join(' or ')}
          </li>)}
        </ul>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={!matchesPreview} onClick={() => onLocate(repeat.marks)}>Show exact repeats on verified page</Button>
          <Button size="sm" variant="outline" disabled={!matchesPreview || !canUse} onClick={() => onUse(repeat.marks)}>Use {repeat.marks.points.length} marks in count draft</Button>
        </div>
        <p className="text-xs text-muted-foreground">Staging does not save a quantity. Record for review and accept separately.</p>
      </div>}
    </>}
  </section>
}
