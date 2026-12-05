'use client'

import { useEffect, useRef, useState } from 'react'
import type { Vec2 } from '@permitzip/bim-kernel'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { findLocalPdfText, hasOriginalPdfPin, MAX_PDF_TEXT_QUERY, readLocalPdfText, type LocalPdfText, type LocalPdfTextPin } from './local-pdf-text'

export function LocalPdfTextSearch({ pin, verifiedPreviewSize, onLocate }: {
  readonly pin: LocalPdfTextPin
  readonly verifiedPreviewSize?: Vec2
  readonly onLocate: (anchor: Vec2 | undefined) => void
}) {
  const active = useRef<AbortController | null>(null)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState<LocalPdfText | null>(null)
  const [query, setQuery] = useState('')
  useEffect(() => () => active.current?.abort(), [])
  const supported = hasOriginalPdfPin(pin)
  const page = result?.coverage === 'not-read' ? null : result
  const matchingPreview = page?.pageSize && verifiedPreviewSize && page.pageSize.x === verifiedPreviewSize.x && page.pageSize.y === verifiedPreviewSize.y
  const matches = page && query.trim() ? findLocalPdfText(page, query) : null
  function clear() {
    active.current?.abort()
    setResult(null)
    setQuery('')
    setReading(false)
    onLocate(undefined)
  }
  async function read(file: File) {
    clear()
    const request = new AbortController()
    active.current = request
    setReading(true)
    try {
      const readback = await readLocalPdfText(file, pin, request.signal)
      if (!request.signal.aborted) setResult(readback)
    } catch {
      if (!request.signal.aborted) setResult({ coverage: 'not-read', reason: 'The selected PDF page could not be read in this browser.' })
    } finally {
      if (!request.signal.aborted) setReading(false)
    }
  }

  return <section aria-label="Local PDF text search" className="space-y-2 border-t pt-3">
    <h3 className="text-sm font-medium">Search embedded PDF text</h3>
    <p className="text-xs text-muted-foreground">Choose the original pinned PDF from this device to search this page only. The file stays in this browser. OCR is not used.</p>
    {!supported ? <p className="text-sm"><Badge variant="secondary">Not read</Badge> A verified original PDF hash is required. A rendered page preview cannot verify PDF text.</p> : <>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Original pinned PDF from this device" type="file" accept=".pdf,application/pdf" className="max-w-sm" onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void read(file)
        }} />
        {(reading || result) && <Button size="sm" variant="ghost" onClick={clear}>{reading ? 'Cancel text read' : 'Clear local text'}</Button>}
      </div>
      {reading ? <p role="status" className="text-sm">Verifying the local file and reading page {pin.page}…</p> : !result ?
        <p className="text-sm"><Badge variant="secondary">Not read</Badge> No local PDF selected.</p> : null}
      {result?.coverage === 'not-read' && <p role="status" className="text-sm"><Badge variant="secondary">Not read</Badge> {result.reason}</p>}
      {page?.coverage === 'no-embedded-text' && <p role="status" className="text-sm"><Badge variant="secondary">No embedded text</Badge> The page had no readable text layer. Image-only or outlined text was not searched. No OCR was run.</p>}
      {page?.coverage === 'partial' && <p role="status" className="text-sm"><Badge variant="secondary">Read partially</Badge> This page reached the local text limit. A missing match does not mean the whole page is clear.</p>}
      {page?.coverage === 'read' && <p role="status" className="text-sm"><Badge variant="secondary">Embedded text read</Badge> Only this page's readable PDF text runs were checked.</p>}
      {page && page.runs.length > 0 && <>
        <Input aria-label="Find text on the pinned PDF page" maxLength={MAX_PDF_TEXT_QUERY} placeholder="Find text in a PDF text run" value={query} onChange={(e) => {
          setQuery(e.target.value)
          onLocate(undefined)
        }} />
        <p className="text-xs text-muted-foreground">Literal, case-insensitive search within text runs. It cannot find words that are split across separate runs or drawn as shapes.</p>
      </>}
      {matches && <>
        <p role="status" className="text-sm">{matches.matches ? `${matches.matches} matching text run${matches.matches === 1 ? '' : 's'}${matches.matches > matches.hits.length ? ` · showing ${matches.hits.length}` : ''}` :
          page?.coverage === 'partial' ? 'No matches in the part of the text that was read.' : 'No matches in the embedded text that was read.'}</p>
        <ul className="space-y-1">
          {matches.hits.map((hit, i) => <li key={i} className="space-y-1 rounded-md border p-2 text-sm">
            <p className="break-words">{hit.text.slice(0, 240)}{hit.text.length > 240 ? '…' : ''}</p>
            <p className="break-words text-xs text-muted-foreground">{page?.pin.name} · page {page?.pin.page}{hit.anchor ?
              ` · text origin ${hit.anchor.x.toFixed(1)}, ${hit.anchor.y.toFixed(1)} PDF points from lower left` : ' · page citation only'}</p>
            {matchingPreview && hit.anchor && <Button size="sm" variant="link" aria-label={`Locate text match ${i + 1} on the verified page`} onClick={() => onLocate(hit.anchor)}>Locate text origin</Button>}
          </li>)}
        </ul>
      </>}
    </>}
  </section>
}
