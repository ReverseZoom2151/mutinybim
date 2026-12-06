'use client'

import { useEffect, useRef, useState } from 'react'
import type { Vec2 } from '@permitzip/bim-kernel'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { findLocalPdfTextPages, hasOriginalPdfPin, MAX_LOCAL_PDF_TEXT_PAGES, MAX_PDF_TEXT_QUERY, readLocalPdfTextPages, type LocalPdfTextPage, type LocalPdfTextPin } from './local-pdf-text'

export function LocalPdfTextSearch({ pin, verifiedPreviewSize, onLocate }: {
  readonly pin: LocalPdfTextPin
  readonly verifiedPreviewSize?: Vec2
  readonly onLocate: (anchor: Vec2 | undefined) => void
}) {
  const active = useRef<AbortController | null>(null)
  const [reading, setReading] = useState(false)
  const [result, setResult] = useState<readonly LocalPdfTextPage[] | null>(null)
  const [requestedPages, setRequestedPages] = useState(String(pin.page))
  const [query, setQuery] = useState('')
  useEffect(() => () => active.current?.abort(), [])
  const supported = hasOriginalPdfPin(pin)
  const matches = result && query.trim() ? findLocalPdfTextPages(result, query) : null
  const canSearch = result?.some((page) => page.coverage !== 'not-read' && page.runs.length > 0)
  function clear() {
    active.current?.abort()
    setResult(null)
    setQuery('')
    setReading(false)
    onLocate(undefined)
  }
  async function read(file: File) {
    clear()
    const pageParts = requestedPages.split(',').map((part) => part.trim())
    const pages = pageParts.map(Number)
    if (pages.length > MAX_LOCAL_PDF_TEXT_PAGES || pageParts.some((part, i) => !/^\d+$/.test(part) || !Number.isSafeInteger(pages[i]) || (pages[i] ?? 0) < 1)) {
      setResult([{ coverage: 'not-read', pin, reason: 'Provide up to 12 positive page numbers, separated by commas.' }])
      return
    }
    const request = new AbortController()
    active.current = request
    setReading(true)
    try {
      const readback = await readLocalPdfTextPages(file, pin, pages, request.signal)
      if (!request.signal.aborted) setResult(readback)
    } catch {
      if (!request.signal.aborted) setResult(pages.map((page) => ({ coverage: 'not-read', pin: { ...pin, page }, reason: 'The selected PDF page could not be read in this browser.' })))
    } finally {
      if (!request.signal.aborted) setReading(false)
    }
  }

  return <section aria-label="Local PDF text search" className="space-y-2 border-t pt-3">
    <h3 className="text-sm font-medium">Search embedded PDF text</h3>
    <p className="text-xs text-muted-foreground">Choose the original pinned PDF from this device to search selected pages of that revision. The file stays in this browser. OCR is not used.</p>
    {!supported ? <div className="text-sm"><Badge variant="secondary">Not read</Badge> A verified original PDF hash is required. A rendered page preview cannot verify PDF text.</div> : <>
      <Input aria-label="PDF pages to search" maxLength={200} value={requestedPages}
        onChange={(e) => { clear(); setRequestedPages(e.target.value) }} />
      <p className="text-xs text-muted-foreground">Enter up to 12 comma-separated page numbers, then choose the file.</p>
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Original pinned PDF from this device" type="file" accept=".pdf,application/pdf" className="max-w-sm" onChange={(e) => {
          const file = e.currentTarget.files?.[0]
          e.currentTarget.value = ''
          if (file) void read(file)
        }} />
        {(reading || result) && <Button size="sm" variant="ghost" onClick={clear}>{reading ? 'Cancel text read' : 'Clear local text'}</Button>}
      </div>
      {reading ? <p role="status" className="text-sm">Verifying the local file and reading page {pin.page}…</p> : !result ?
        <div className="text-sm"><Badge variant="secondary">Not read</Badge> No local PDF selected.</div> : null}
      {result?.map((page) => <div role="status" key={page.pin.page} className="text-sm">
        Page {page.pin.page} · {page.coverage === 'not-read' ? <><Badge variant="secondary">Not read</Badge> {page.reason}</> :
          page.coverage === 'no-embedded-text' ? <><Badge variant="secondary">No embedded text</Badge> Image-only or outlined text was not searched. No OCR was run.</> :
          page.coverage === 'partial' ? <><Badge variant="secondary">Read partially</Badge> This page reached the local text limit.</> :
          <Badge variant="secondary">Embedded text read</Badge>}
      </div>)}
      {canSearch && <>
        <Input aria-label="Find text on the selected PDF pages" maxLength={MAX_PDF_TEXT_QUERY} placeholder="Find text in a PDF text run" value={query} onChange={(e) => {
          setQuery(e.target.value)
          onLocate(undefined)
        }} />
        <p className="text-xs text-muted-foreground">Literal, case-insensitive search within text runs. It cannot find words that are split across separate runs or drawn as shapes.</p>
      </>}
      {matches && <>
        <p role="status" className="text-sm">{matches.matches ? `${matches.matches} matching text run${matches.matches === 1 ? '' : 's'}${matches.matches > matches.hits.length ? ` · showing ${matches.hits.length}` : ''}` :
          matches.incomplete ? 'No matches in the part of the text that was read. Some selected pages were not fully searched.' : 'No matches in the embedded text that was read.'}</p>
        <ul className="space-y-1">
          {matches.hits.map(({ pin: matchPin, pageSize, run: hit }, i) => {
            const matchingPreview = matchPin.digest === pin.digest && matchPin.ref === pin.ref && matchPin.page === pin.page &&
              pageSize && verifiedPreviewSize && pageSize.x === verifiedPreviewSize.x && pageSize.y === verifiedPreviewSize.y
            return <li key={i} className="space-y-1 rounded-md border p-2 text-sm">
              <p className="break-words">{hit.text.slice(0, 240)}{hit.text.length > 240 ? '…' : ''}</p>
              <p className="break-words text-xs text-muted-foreground">{matchPin.name} · page {matchPin.page}{hit.anchor ?
                ` · text origin ${hit.anchor.x.toFixed(1)}, ${hit.anchor.y.toFixed(1)} PDF points from lower left` : ' · page citation only'}</p>
              {matchingPreview && hit.anchor && <Button size="sm" variant="link" aria-label={`Locate text match ${i + 1} on the verified page`} onClick={() => onLocate(hit.anchor)}>Locate text origin</Button>}
            </li>
          })}
        </ul>
      </>}
    </>}
  </section>
}
