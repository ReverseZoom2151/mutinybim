'use client'

import { useEffect, useRef, useState } from 'react'
import {
  MAX_QUANTITY_CSV_BYTES, QUANTITY_CSV_MARK_HEADER, selectSuppliedQuantityCsv, stageQuantityCsv,
  type DrawingUnderlay, type SuppliedQuantityCsv, type SuppliedQuantityMarkReview,
} from '@permitzip/bim-kernel'
import type { EditorDataHost } from '@permitzip/bim-editor-host'
import { readReferencePdf } from '../spaces/reference-pdf'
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

type DrawingReview = {
  readonly marks: readonly SuppliedQuantityMarkReview[]
  readonly checking: boolean
  readonly underlays: readonly DrawingUnderlay[]
  readonly projectId: string
  readonly port: EditorDataHost['underlays']
}

const markStatus = {
  on_page: 'Location checked',
  missing: 'Drawing not found',
  stale: 'Different drawing revision',
  unread: 'Original not checked',
  invalid: 'Invalid mark',
} satisfies Record<SuppliedQuantityMarkReview['state'], string>

export function SuppliedQuantityCsvPreview({ included, disabled, onInclude, candidate, onStage, drawingReview }: {
  readonly included: SuppliedQuantityCsv | undefined
  readonly disabled: boolean
  readonly onInclude: (value: SuppliedQuantityCsv | undefined) => void
  readonly candidate: SuppliedQuantityCsv | undefined
  readonly onStage: (value: SuppliedQuantityCsv | undefined) => void
  readonly drawingReview?: DrawingReview
}) {
  const [markLine, setMarkLine] = useState<number>()
  const [page, setPage] = useState(0)
  const [lines, setLines] = useState<ReadonlySet<number>>()
  const picked = drawingReview?.marks.find((entry) => entry.line === markLine && entry.state === 'on_page')
  const drawing = picked?.state === 'on_page' ? drawingReview?.underlays.find((u) => u.id === picked.mark.drawingId) : undefined
  const markByLine = new Map(drawingReview?.marks.map((entry) => [entry.line, entry]))
  const eligible = candidate?.rows.filter((row) => !row.markup || (!drawingReview?.checking && markByLine.get(row.line)?.state === 'on_page')) ?? []
  const selected = eligible.filter((row) => lines?.has(row.line))
  const rows = [...(candidate?.rows ?? []), ...(candidate?.excluded ?? [])].sort((a, b) => a.line - b.line)
  const size = 20
  const pages = Math.ceil(rows.length / size)
  const pageIndex = Math.max(0, Math.min(page, pages - 1))
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const generation = useRef(0)
  useEffect(() => () => { generation.current++ }, [])
  const read = async (file: File) => {
    const request = ++generation.current
    setLoading(true)
    onStage(undefined)
    setMarkLine(undefined)
    setPage(0)
    setLines(undefined)
    setError(undefined)
    onInclude(undefined)
    try {
      const next = await readSuppliedQuantityCsv(file)
      if (request === generation.current) onStage(next)
    } catch (problem) {
      if (request === generation.current) setError(problem instanceof Error ? problem.message : 'This local CSV could not be read.')
    } finally { if (request === generation.current) setLoading(false) }
  }
  return (
    <section className="space-y-2 rounded-md border p-3" aria-label="Supplied CSV evidence">
      <h3 className="text-sm font-medium">Stage supplied CSV quantities</h3>
      <p className="text-xs text-muted-foreground">Use label, kind, quantity, unit, with an optional markup_note. A supplied point, line or outline can be checked against a pinned PDF. The CSV stays local, and none of its values enter measured totals.</p>
      {drawingReview && <details className="space-y-1 text-xs">
        <summary>CSV drawing mark format and saved drawing pins</summary>
        <code className="block break-all">{QUANTITY_CSV_MARK_HEADER}</code>
        <p>Use point, polyline or polygon. Enter X and Y in PDF points from the lower left. Separate pairs with | and do not repeat the first point in a polygon. Use the displayed drawing ID, page and SHA-256 value exactly. Append item_id to track exact item IDs and withhold duplicates.</p>
        <ul className="max-h-24 overflow-y-auto break-all">
          {drawingReview.underlays.map(({ id, source }) => (
            <li key={id}>{source.name} · ID {id} · page {source.page} · {source.sourceDigest?.startsWith('sha256:') ? source.sourceDigest : 'Original PDF not pinned'}</li>
          ))}
        </ul>
      </details>}
      <Input type="file" accept=".csv,text/csv" aria-label="Choose local quantity CSV" disabled={disabled} onChange={(e) => {
        const file = e.currentTarget.files?.[0]
        e.currentTarget.value = ''
        if (file) void read(file)
      }} />
      {loading && <p role="status" className="text-xs">Checking CSV rows…</p>}
      {error && <Alert role="alert"><AlertDescription>{error}</AlertDescription></Alert>}
      {candidate && <div className="space-y-2" data-testid="staged-quantity-csv">
        <p className="break-words text-sm">{candidate.source.name} · {candidate.rows.length} supplied · {candidate.excluded.length} excluded</p>
        <Badge variant="secondary">{included ? 'Included as evidence only' : 'Not included yet'}</Badge>
        <Button size="sm" variant="outline" aria-pressed={Boolean(lines)} disabled={disabled} onClick={() => {
          setLines(lines ? undefined : new Set())
          onInclude(undefined)
        }}>Choose individual CSV lines</Button>
        <ul className="max-h-44 space-y-1 overflow-y-auto text-xs">
          {rows.slice(pageIndex * size, (pageIndex + 1) * size).map((row) => {
            if ('reason' in row) return <li key={row.line}>Line {row.line} excluded · {row.reason}</li>
            const review = markByLine.get(row.line)
            return <li key={row.line} className="space-y-1 break-words">
              <span>Line {row.line} · {row.label} · {number.format(measureIn(row.quantity, row.sourceUnit))} {row.sourceUnit}{row.itemId ? ` · ID: ${row.itemId}` : ''}{row.markupNote ? ` · Note: ${row.markupNote}` : ''}</span>
              {lines && <Button size="sm" variant="outline" aria-pressed={lines.has(row.line)}
                disabled={disabled || (!lines.has(row.line) && !eligible.includes(row))} onClick={() => {
                  const next = new Set(lines)
                  if (next.has(row.line)) next.delete(row.line)
                  else next.add(row.line)
                  setLines(next)
                  onInclude(undefined)
                }}>Include line {row.line}</Button>}
              {row.markup && (drawingReview?.checking ? <p role="status">Checking the pinned drawing…</p> : review ? <>
                <Badge variant="secondary">{markStatus[review.state]}</Badge>
                {review.state === 'on_page'
                  ? <Button size="sm" variant="link" onClick={() => setMarkLine(row.line)} aria-pressed={markLine === row.line}>Show line {row.line} on PDF</Button>
                  : <p>{review.reason}</p>}
              </> : null)}
            </li>
          })}
        </ul>
        {drawingReview && !drawingReview.checking && drawing && picked?.state === 'on_page' && (
          <PinnedMarkPicture key={picked.line} review={picked} drawing={drawing} port={drawingReview.port} projectId={drawingReview.projectId} />
        )}
        {pages > 1 && <div className="flex flex-wrap items-center gap-2 text-xs">
          <Button size="sm" variant="outline" disabled={pageIndex === 0} onClick={() => { setMarkLine(undefined); setPage(pageIndex - 1) }}>Previous rows</Button>
          <span>Rows {pageIndex * size + 1}–{Math.min(rows.length, (pageIndex + 1) * size)} of {rows.length}</span>
          <Button size="sm" variant="outline" disabled={pageIndex + 1 === pages} onClick={() => { setMarkLine(undefined); setPage(pageIndex + 1) }}>Next rows</Button>
        </div>}
        {lines && selected.length !== lines.size && <p role="status" className="text-xs">A chosen mark is not currently verified. Wait for its check or remove the line from this selection.</p>}
        <Button size="sm" variant="outline" disabled={disabled || (!included && (lines ? selected.length === 0 || selected.length !== lines.size :
          candidate.rows.length === 0 || (Boolean(drawingReview?.checking) && candidate.rows.some((row) => row.markup !== undefined))))}
          onClick={() => onInclude(included ? undefined : lines ? selectSuppliedQuantityCsv(candidate, new Set(selected.map((row) => row.line))) : candidate)}>
          {included ? 'Remove CSV evidence' : lines ? 'Include selected CSV lines in snapshot' : 'Include CSV evidence in snapshot'}
        </Button>
      </div>}
    </section>
  )
}

function PinnedMarkPicture({ review, drawing, projectId, port }: {
  readonly review: Extract<SuppliedQuantityMarkReview, { state: 'on_page' }>
  readonly drawing: DrawingUnderlay
  readonly projectId: string
  readonly port: EditorDataHost['underlays']
}) {
  const { mark, pageSize } = review
  const [ready, setReady] = useState<{ readonly mark: typeof mark; readonly source: typeof drawing.source; readonly url: string }>()
  const [lost, setLost] = useState<typeof mark>()
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    void readReferencePdf(port, projectId, drawing.source, controller.signal).then(({ blob, digest, info }) => {
      if (controller.signal.aborted) return
      if (digest !== mark.digest || info.page !== mark.page || info.width !== pageSize.x || info.height !== pageSize.y) {
        setLost(mark)
        return
      }
      url = URL.createObjectURL(blob)
      setReady({ mark, source: drawing.source, url })
    }).catch(() => { if (!controller.signal.aborted) setLost(mark) })
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [drawing.source, mark, pageSize, port, projectId])
  if (lost === mark) return <p role="status">The pinned PDF could not be reopened. Check the current drawing again.</p>
  if (ready?.mark !== mark || ready.source !== drawing.source) return <p role="status">Opening the pinned PDF…</p>
  const points = mark.points.map(({ x, y }) => `${x},${pageSize.y - y}`).join(' ')
  return <figure className="space-y-1">
    <div className="relative max-w-md overflow-hidden rounded-md border">
      {/* eslint-disable-next-line @next/next/no-img-element -- image bytes reopened from exact page, never a remote URL */}
      <img className="block w-full" src={ready.url} alt={`${drawing.source.name} page ${mark.page}`} />
      <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${pageSize.x} ${pageSize.y}`} preserveAspectRatio="none">
        {mark.kind === 'polygon' && <polygon points={points} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        {mark.kind === 'polyline' && <polyline points={points} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
        {mark.kind === 'point' && mark.points.map(({ x, y }) => <circle key={`${x},${y}`} cx={x} cy={pageSize.y - y} r={Math.max(pageSize.x, pageSize.y) / 80} fill="var(--mutiny-selection)" />)}
      </svg>
    </div>
    <figcaption className="text-xs">Supplied mark from line {review.line}, shown on the pinned PDF. Its stated quantity was not measured.</figcaption>
  </figure>
}
