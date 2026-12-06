'use client'

import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { NativeSelect } from '@permitzip/bim-ui'
import type { DrawingUnderlay, Vec2 } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { normalizedToSource } from '../../contracts/bim/underlays/formats'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { PdfRevisionImpact } from './PdfRevisionImpact'
import { ReviewedPdfCarryForward, type PdfCarryForwardContext } from './ReviewedPdfCarryForward'
import type { PdfChangeRegion, PdfImpactReview } from './pdf-revision-impact'
import { PdfScheduleImpactReview } from './PdfScheduleImpactReview'
import { verifyScheduleImpact, type ReviewedScheduleImpact } from './pdf-schedule-impact'
import { MAX_IMPACT_PAIRS, collectPdfImpactSet, impactEvidenceKey, type ReviewedImpactPair } from './pdf-revision-impact-set'
import { alignPdfRevisionAnchors, onPdfPage, pdfRevisionSourceReceipt, pinnedPdfRevisions, readPinnedPdfRevision, revisionPairProblem, revisionSvgMatrix, type PinnedPdfRevision } from './pdf-revision-pair'

type ComparisonProps = {
  readonly projectId: string; readonly underlays: readonly DrawingUnderlay[]; readonly carry?: PdfCarryForwardContext
}

export function PdfRevisionComparison(props: ComparisonProps) {
  return <RevisionWorkspace key={props.projectId} {...props} />
}

function RevisionWorkspace({ projectId, underlays, carry }: ComparisonProps) {
  const choices = useMemo(() => pinnedPdfRevisions(underlays), [underlays])
  const port = useEditorHost().data.underlays
  const latest = useRef(underlays)
  latest.current = underlays
  const latestCarry = useRef(carry)
  latestCarry.current = carry
  const active = useRef<AbortController | null>(null)
  const [pairs, setPairs] = useState<readonly ReviewedImpactPair[]>([])
  const [scheduleLinks, setScheduleLinks] = useState<readonly ReviewedScheduleImpact[]>([])
  const [notice, setNotice] = useState('')
  const [checking, setChecking] = useState(false)
  useEffect(() => () => active.current?.abort(), [])
  const [earlierKey, chooseEarlier] = useState('')
  const [laterKey, chooseLater] = useState('')
  const earlier = choices.find((r) => r.key === earlierKey), later = choices.find((r) => r.key === laterKey)
  const problem = earlier && later ? revisionPairProblem(earlier, later) : undefined
  const options = choices.map(({ key, source }) => <option key={key} value={key}>{source.name} · page {source.page} · {source.sourceDigest.slice(-10)}</option>)
  function keep(entry: ReviewedImpactPair) {
    if (active.current) return
    const existing = pairs.find((r) => r.earlier.key === entry.earlier.key)
    if (existing && existing.later.key !== entry.later.key) {
      setNotice('An earlier page already has a later page in this set. Remove its pair before changing the mapping.')
      return
    }
    if (!existing && pairs.length === MAX_IMPACT_PAIRS) {
      setNotice(`This review set already has ${MAX_IMPACT_PAIRS} pairs.`)
      return
    }
    setPairs(existing ? pairs.map((p) => p === existing ? entry : p) : [...pairs, entry])
    setNotice('Pair kept in this review set. Nothing was changed in the model.')
  }
  async function downloadSet() {
    if (active.current) return
    const request = new AbortController()
    active.current = request
    setChecking(true)
    setNotice('')
    try {
      const report = await collectPdfImpactSet(port, projectId, underlays, pairs, request.signal)
      if (request.signal.aborted) return
      if (latest.current !== underlays) throw new Error('The saved drawing evidence changed during verification. Check again.')
      const snapshot = scheduleLinks.length ? latestCarry.current?.readConfirmed() : null
      if (scheduleLinks.length && !snapshot) throw new Error('Save the current model before rechecking the schedule links.')
      const scheduleImpact = snapshot ? verifyScheduleImpact(snapshot, pairs, scheduleLinks) : undefined
      downloadJson(scheduleImpact ? { ...report, scheduleImpact } : report, 'pdf-revision-impact-set.json')
    } catch (problem) {
      if (!request.signal.aborted) setNotice(`Nothing was downloaded. ${problem instanceof Error ? problem.message : 'The impact set could not be verified.'}`)
    } finally {
      active.current = null
      if (!request.signal.aborted) setChecking(false)
    }
  }
  return <section aria-label="Compare pinned PDF revisions" className="space-y-3">
    <h3 className="font-medium">Compare pinned PDF revisions</h3>
    <p className="text-sm text-muted-foreground">Choose the earlier and later page yourself. Pick the same two features, in the same order, on each page. The preview does not edit the PDFs or carry measurements forward.</p>
    {choices.length < 2 ? <p className="text-sm">Pin two PDF revisions first. Previously accepted measurement sources can also be chosen if the host still serves them.</p> : <>
      <div className="flex flex-wrap gap-2">
        <NativeSelect aria-label="Earlier pinned page" value={earlier?.key ?? ''} onChange={(e) => chooseEarlier(e.target.value)}>
          <option value="">Choose earlier pinned page</option>{options}
        </NativeSelect>
        <NativeSelect aria-label="Later pinned page" value={later?.key ?? ''} onChange={(e) => chooseLater(e.target.value)}>
          <option value="">Choose later pinned page</option>{options}
        </NativeSelect>
      </div>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {earlier && later && !problem && <ComparePair key={JSON.stringify([projectId, earlier.key, earlier.pageSize, later.key, later.pageSize])}
        projectId={projectId} earlier={earlier} later={later} underlays={underlays} carry={carry} keep={keep} />}
    </>}
    {pairs.length > 0 && <section aria-label="PDF revision impact set" className="space-y-2 border-t pt-3">
      <h4 className="font-medium">PDF revision impact set</h4>
      <p className="text-sm text-muted-foreground">Only the marked regions on these explicitly paired sheets were checked. No carry-forward was approved by this set.</p>
      <ul className="space-y-2">{pairs.map((pair, i) => <li key={pair.earlier.key} className="space-y-1 rounded-md border p-2 text-sm">
        <p>{pair.earlier.source.name} · page {pair.earlier.source.page} · {pair.earlier.source.sourceDigest.slice(-10)} → {pair.later.source.name} · page {pair.later.source.page} · {pair.later.source.sourceDigest.slice(-10)}</p>
        <p>{pair.review.rows.filter((row) => row.status === 'fresh-review').length} measurements need fresh review · {pair.regions.length} marked regions</p>
        <Button size="sm" variant="outline" disabled={checking} onClick={() => {
          setPairs(pairs.filter((p) => p !== pair)); setNotice('')
          setScheduleLinks((rows) => rows.filter((row) => row.locator.earlierKey !== pair.earlier.key))
        }}>Remove pair {i + 1}</Button>
      </li>)}</ul>
      {carry && <PdfScheduleImpactReview pairs={pairs} saved={carry.readConfirmed} links={scheduleLinks} disabled={checking}
        onRemove={(link) => setScheduleLinks((rows) => rows.filter((r) => r !== link))}
        onKeep={(link) => setScheduleLinks((rows) => [
          ...rows.filter((r) => !(r.locator.earlierKey === link.locator.earlierKey && r.locator.underlayId === link.locator.underlayId &&
            r.locator.measurementId === link.locator.measurementId)), link,
        ])} />}
      <Button size="sm" variant="outline" disabled={checking} onClick={() => void downloadSet()}>
        {checking ? 'Checking retained page pairs…' : 'Download checked impact set'}
      </Button>
    </section>}
    {notice && <p role="status" className="text-sm">{notice}</p>}
  </section>
}

function downloadJson(receipt: unknown, name: string) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2) + '\n'], { type: 'application/json' }))
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

type OpenPage = { readonly url: string; readonly pageSize: Vec2 }
type Loaded = { readonly state: 'loading' } | { readonly state: 'unavailable'; readonly reason: string } |
  { readonly state: 'ready'; readonly earlier: OpenPage; readonly later: OpenPage }

function ComparePair({ projectId, earlier, later, underlays, carry, keep }: {
  readonly projectId: string; readonly earlier: PinnedPdfRevision; readonly later: PinnedPdfRevision
  readonly underlays: readonly DrawingUnderlay[]
  readonly carry?: PdfCarryForwardContext
  readonly keep: (entry: ReviewedImpactPair) => void
}) {
  const port = useEditorHost().data.underlays
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [earlierAnchors, setEarlierAnchors] = useState<readonly Vec2[]>([])
  const [laterAnchors, setLaterAnchors] = useState<readonly Vec2[]>([])
  const [layer, setLayer] = useState<'blend' | 'earlier' | 'later'>('blend')
  useEffect(() => {
    const request = new AbortController()
    const urls: string[] = []
    setLoaded({ state: 'loading' })
    setEarlierAnchors([])
    setLaterAnchors([])
    function open(revision: PinnedPdfRevision, side: 'Earlier' | 'Later') {
      return readPinnedPdfRevision(port, projectId, revision, request.signal).catch((err: unknown) => {
        throw new Error(`${side} revision unavailable. ${err instanceof Error ? err.message : 'Its pinned preview could not be verified.'}`)
      })
    }
    void Promise.all([open(earlier, 'Earlier'), open(later, 'Later')]).then(([a, b]) => {
      if (request.signal.aborted) return
      function image(page: typeof a): OpenPage {
        const url = URL.createObjectURL(page.blob)
        urls.push(url)
        return { url, pageSize: page.pageSize }
      }
      setLoaded({ state: 'ready', earlier: image(a), later: image(b) })
    }).catch((err: unknown) => {
      if (!request.signal.aborted) setLoaded({ state: 'unavailable', reason: err instanceof Error ? err.message : 'One pinned page could not be opened.' })
    })
    return () => { request.abort(); for (const url of urls) URL.revokeObjectURL(url) }
  }, [port, projectId, earlier, later])

  if (loaded.state === 'loading') return <p role="status" className="text-sm">Verifying the two saved revisions…</p>
  if (loaded.state === 'unavailable') return <Alert variant="destructive">
    <AlertTitle>Comparison unavailable</AlertTitle><AlertDescription>{loaded.reason} No other source was substituted.</AlertDescription>
  </Alert>
  const ea = { anchors: earlierAnchors, pageSize: loaded.earlier.pageSize }, la = { anchors: laterAnchors, pageSize: loaded.later.pageSize }
  const alignment = alignPdfRevisionAnchors(ea, la)
  const { x: width, y: height } = loaded.earlier.pageSize
  function failedImage(side: 'Earlier' | 'Later') {
    setLoaded({ state: 'unavailable', reason: `${side} revision unavailable. Its verified preview could not be displayed.` })
  }
  function download(impact?: { readonly regions: readonly PdfChangeRegion[]; readonly review: PdfImpactReview }) {
    if (typeof alignment === 'string') return
    // This is a local review record, never accepted model or measurement evidence.
    const receipt = {
      schema: impact ? 'mutiny.pdf-revision-impact/1' : 'mutiny.pdf-revision-alignment/1',
      status: 'comparison-only', units: 'PDF points from lower left',
      earlier: { source: pdfRevisionSourceReceipt(earlier.source), ...ea },
      later: { source: pdfRevisionSourceReceipt(later.source), ...la }, laterToEarlier: alignment,
      ...(impact ? { impact: { approvedAlignment: true, coordinatePage: 'later', coverage: 'marked-regions-only', ...impact } } : {}),
    }
    downloadJson(receipt, impact ? 'pdf-revision-impact.json' : 'pdf-revision-alignment.json')
  }
  return <>
    <div className="grid gap-3 sm:grid-cols-2">
      <AnchorPage side="Earlier" page={loaded.earlier} name={earlier.source.name} anchors={earlierAnchors} onAnchors={setEarlierAnchors} onImageError={() => failedImage('Earlier')} />
      <AnchorPage side="Later" page={loaded.later} name={later.source.name} anchors={laterAnchors} onAnchors={setLaterAnchors} onImageError={() => failedImage('Later')} />
    </div>
    {typeof alignment === 'string' ? <p role="status" className="text-sm">{alignment}</p> : <>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Aligned preview layers" value={layer} onChange={(e) => {
          const value = e.target.value
          if (value === 'blend' || value === 'earlier' || value === 'later') setLayer(value)
        }}>
          <option value="blend">Blend both revisions</option><option value="earlier">Earlier only</option><option value="later">Later only</option>
        </NativeSelect>
        <Button size="sm" variant="outline" onClick={() => download()}>Download alignment review</Button>
      </div>
      <svg role="img" aria-label="Aligned PDF revision preview" viewBox={`0 0 ${width} ${height}`} className="block h-auto max-h-[45vh] w-full overflow-hidden rounded-md border">
        {layer !== 'later' && <image href={loaded.earlier.url} width={width} height={height} preserveAspectRatio="none" onError={() => failedImage('Earlier')} />}
        {layer !== 'earlier' && <image href={loaded.later.url} width={loaded.later.pageSize.x} height={loaded.later.pageSize.y}
          preserveAspectRatio="none" transform={`matrix(${revisionSvgMatrix(alignment, height, loaded.later.pageSize.y).join(' ')})`}
          opacity={layer === 'blend' ? 0.5 : 1} onError={() => failedImage('Later')} />}
        <AnchorMarks anchors={ea.anchors} page={ea.pageSize} />
      </svg>
      <p className="text-sm">Later to earlier: {alignment.angleDeg.toFixed(2)}° rotation · {alignment.translation.x.toFixed(2)}, {alignment.translation.y.toFixed(2)} PDF points from the lower left. Second anchor offset {alignment.secondAnchorResidual.toFixed(2)} points.</p>
      <p className="text-xs text-muted-foreground">The overlay is clipped to the earlier page. Two matching anchors only guide inspection. They do not prove that the rest of the pages match.</p>
      <PdfRevisionImpact key={JSON.stringify([ea.anchors, la.anchors])} underlays={underlays} earlierKey={earlier.key} earlierSize={ea.pageSize}
        later={loaded.later} alignment={alignment} onImageError={() => failedImage('Later')}
        onDownload={(regions, review) => download({ regions, review })}
        onKeep={(regions, review) => keep({
          earlier: { ...earlier, ...ea }, later: { ...later, ...la }, alignment, regions, review,
          evidenceKey: impactEvidenceKey(underlays, earlier.key),
        })}
        renderCarry={carry ? (regions, impact) => <ReviewedPdfCarryForward key={JSON.stringify(regions)}
          projectId={projectId} underlays={underlays} earlier={{ ...earlier, pageSize: ea.pageSize }} later={{ ...later, ...loaded.later }}
          earlierAnchors={earlierAnchors} laterAnchors={laterAnchors} regions={regions} impact={impact} context={carry} /> : undefined} />
    </>}
  </>
}

function AnchorMarks({ anchors, page }: { readonly anchors: readonly Vec2[]; readonly page: Vec2 }) {
  const radius = Math.min(page.x, page.y) / 35
  return <>{anchors.map((p, i) => <g key={i}>
    <circle cx={p.x} cy={page.y - p.y} r={radius} fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    <text x={p.x + radius} y={page.y - p.y - radius} fill="var(--mutiny-selection)" fontSize={radius * 1.6}>{i + 1}</text>
  </g>)}</>
}

function AnchorPage({ side, page, name, anchors, onAnchors, onImageError }: {
  readonly side: 'Earlier' | 'Later'; readonly page: OpenPage; readonly name: string; readonly anchors: readonly Vec2[]
  readonly onAnchors: (points: readonly Vec2[]) => void; readonly onImageError: () => void
}) {
  const [x, setX] = useState('')
  const [y, setY] = useState('')
  const point = { x: Number(x), y: Number(y) }
  const filled = anchors.length >= 2
  function pick(p: Vec2) {
    if (!filled && onPdfPage(p, page.pageSize)) onAnchors([...anchors, p])
  }
  function click(event: MouseEvent<HTMLImageElement>) {
    const b = event.currentTarget.getBoundingClientRect()
    if (b.width > 0 && b.height > 0)
      pick(normalizedToSource({ x: (event.clientX - b.left) / b.width, y: (event.clientY - b.top) / b.height }, page.pageSize.x, page.pageSize.y))
  }
  return <div className="min-w-0 space-y-2">
    <p className="text-sm font-medium">{side} · {name}</p>
    <div className="relative overflow-hidden rounded-md border">
      {/* eslint-disable-next-line @next/next/no-img-element -- exact verified preview bytes */}
      <img className={`block w-full ${filled ? '' : 'cursor-crosshair'}`} src={page.url} alt={`${side} verified PDF preview`} onClick={click} onError={onImageError} draggable={false} />
      <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${page.pageSize.x} ${page.pageSize.y}`} preserveAspectRatio="none">
        <AnchorMarks anchors={anchors} page={page.pageSize} />
      </svg>
    </div>
    <p className="text-xs text-muted-foreground">{filled ? 'Both anchors picked.' : `Pick anchor ${anchors.length + 1} in the preview or enter PDF points from the lower left.`}</p>
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label={`${side} anchor x`} type="number" step="any" placeholder="Page x" className="w-24" value={x} onChange={(e) => setX(e.target.value)} />
      <Input aria-label={`${side} anchor y`} type="number" step="any" placeholder="Page y" className="w-24" value={y} onChange={(e) => setY(e.target.value)} />
      <Button size="sm" variant="outline" aria-label={`Add ${side.toLowerCase()} anchor`} disabled={filled || !x || !y || !onPdfPage(point, page.pageSize)} onClick={() => pick(point)}>Add anchor</Button>
      <Button size="sm" variant="ghost" aria-label={`Undo ${side.toLowerCase()} anchor`} disabled={!anchors.length} onClick={() => onAnchors(anchors.slice(0, -1))}>Undo anchor</Button>
    </div>
  </div>
}
