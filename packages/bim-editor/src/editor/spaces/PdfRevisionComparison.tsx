'use client'

import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import { NativeSelect } from '@permitzip/bim-ui'
import type { DrawingUnderlay, Vec2 } from '@permitzip/bim-kernel'
import { useEditorHost } from '@permitzip/bim-editor/host'
import { normalizedToSource } from '../../contracts/bim/underlays/formats'
import { Alert, AlertDescription, AlertTitle } from '../../ui/alert'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { correspondenceDraft, initialCorrespondenceFields, PdfRevisionCorrespondence, type CorrespondenceFields } from './PdfRevisionCorrespondence'
import { adjacentSheetOverlapPt2, adjacentSheetViewBox, checkSheetSeam, composeAdjacentSheetAlignment, sheetChainViewBox, type SheetSeamCheck, SHEET_SEAM_ANCHOR_CLEARANCE_PT, SHEET_SEAM_TOLERANCE_PT } from './pdf-adjacent-seam'
import { reviewPdfRevisionCorrespondence } from './pdf-revision-correspondence'
import { alignPdfRevisionAnchors, onPdfPage, pdfRevisionSourceReceipt, pinnedPdfRevisions, readPinnedPdfRevision, revisionPairProblem, revisionSvgMatrix, type PdfPairMode, type PdfRigidAlignment, type PinnedPdfRevision } from './pdf-revision-pair'

export function PdfRevisionComparison({ projectId, underlays, mode = 'revision' }: {
  readonly projectId: string; readonly underlays: readonly DrawingUnderlay[]; readonly mode?: PdfPairMode
}) {
  const adjacent = mode === 'adjacent'
  const choices = useMemo(() => pinnedPdfRevisions(underlays), [underlays])
  const [earlierKey, chooseEarlier] = useState('')
  const [laterKey, chooseLater] = useState('')
  const [thirdKey, chooseThird] = useState('')
  const earlier = choices.find((r) => r.key === earlierKey), later = choices.find((r) => r.key === laterKey)
  const third = adjacent ? choices.find((r) => r.key === thirdKey) : undefined
  const problem = earlier && later ? revisionPairProblem(earlier, later, mode) : undefined
  const chainProblem = earlier && later && third ? revisionPairProblem(later, third, 'adjacent') ?? revisionPairProblem(earlier, third, 'adjacent') : undefined
  const options = choices.map(({ key, source }) => <option key={key} value={key}>{source.name} · page {source.page} · {source.sourceDigest.slice(-10)}</option>)
  const label = adjacent ? 'Check adjacent PDF sheets' : 'Compare pinned PDF revisions'
  const firstLabel = adjacent ? 'First pinned sheet' : 'Earlier pinned page'
  const secondLabel = adjacent ? 'Second pinned sheet' : 'Later pinned page'
  return <section aria-label={label} className="space-y-3">
    <h3 className="font-medium">{label}</h3>
    <p className="text-sm text-muted-foreground">{adjacent
      ? 'Choose two or three adjoining sheets. For each join, pick two matching fit features in order and one independent seam feature. This is a preview only.'
      : 'Choose the earlier and later page yourself. Pick the same two features, in the same order, on each page. The preview does not edit the PDFs or carry measurements forward.'}</p>
    {adjacent && (!earlier || !later || problem) && <p role="status" className="text-sm">Seam not checked. Choose two verified pinned sheets.</p>}
    {choices.length < 2 ? <p className="text-sm">{adjacent
      ? 'Pin two PDF pages first. They can come from the same PDF.'
      : 'Pin two PDF revisions first. Previously accepted measurement sources can also be chosen if the host still serves them.'}</p> : <>
      <div className="flex flex-wrap gap-2">
        <NativeSelect aria-label={firstLabel} value={earlier?.key ?? ''} onChange={(e) => chooseEarlier(e.target.value)}>
          <option value="">Choose {firstLabel.toLowerCase()}</option>{options}
        </NativeSelect>
        <NativeSelect aria-label={secondLabel} value={later?.key ?? ''} onChange={(e) => chooseLater(e.target.value)}>
          <option value="">Choose {secondLabel.toLowerCase()}</option>{options}
        </NativeSelect>
        {adjacent && choices.length >= 3 && <NativeSelect aria-label="Optional third pinned sheet" value={third?.key ?? ''} onChange={(e) => chooseThird(e.target.value)}>
          <option value="">Two sheets only</option>{options}
        </NativeSelect>}
      </div>
      {chainProblem && <p role="alert" className="text-sm text-destructive">{chainProblem}</p>}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {!adjacent && (!earlier || !later) && <p role="status" className="text-sm">Unpaired. Choose both pinned revisions before comparing their geometry.</p>}
      {earlier && later && !problem && (third ? !chainProblem && <ReviewSheetChain
        key={JSON.stringify([projectId, ...[earlier, later, third].map(({ key, pageSize }) => [key, pageSize])])}
        projectId={projectId} first={earlier} middle={later} last={third} /> :
        <ComparePair key={JSON.stringify([mode, projectId, earlier.key, earlier.pageSize, later.key, later.pageSize])}
          projectId={projectId} earlier={earlier} later={later} adjacent={adjacent} />)}
    </>}
  </section>
}

type OpenPage = { readonly url: string; readonly pageSize: Vec2 }
type ChainFit = {
  readonly earlier: OpenPage
  readonly later: OpenPage
  readonly alignment: PdfRigidAlignment
  readonly seam: Exclude<SheetSeamCheck, { readonly status: 'not-checked' }>
}
type PageSide = 'Earlier' | 'Later' | 'First' | 'Second'
type Loaded = { readonly state: 'loading' } | { readonly state: 'unavailable'; readonly reason: string } |
  { readonly state: 'ready'; readonly earlier: OpenPage; readonly later: OpenPage }

function ReviewSheetChain({ projectId, first, middle, last }: {
  readonly projectId: string; readonly first: PinnedPdfRevision; readonly middle: PinnedPdfRevision; readonly last: PinnedPdfRevision
}) {
  const [firstFit, captureFirst] = useState<ChainFit>()
  const [secondFit, captureSecond] = useState<ChainFit>()
  const composed = firstFit && secondFit ? composeAdjacentSheetAlignment(firstFit.alignment, secondFit.alignment) : undefined
  return <>
    <section aria-label="First seam" className="space-y-3">
      <h4 className="font-medium">First seam (sheets 1 and 2)</h4>
      <ComparePair projectId={projectId} earlier={first} later={middle} adjacent capture={captureFirst} included={Boolean(firstFit)} />
    </section>
    <section aria-label="Second seam" className="space-y-3">
      <h4 className="font-medium">Second seam (sheets 2 and 3)</h4>
      <ComparePair projectId={projectId} earlier={middle} later={last} adjacent capture={captureSecond} included={Boolean(secondFit)} />
    </section>
    {firstFit && secondFit && composed ? <SheetChainPreview firstFit={firstFit} secondFit={secondFit} composed={composed}
      clearFirst={() => captureFirst(undefined)} clearSecond={() => captureSecond(undefined)} /> :
      <p role="status" className="text-sm">Include a fit with an independently checked feature for each seam to view the three-sheet preview.</p>}
  </>
}

function SheetChainPreview({ firstFit, secondFit, composed, clearFirst, clearSecond }: {
  readonly firstFit: ChainFit; readonly secondFit: ChainFit; readonly composed: PdfRigidAlignment
  readonly clearFirst: () => void; readonly clearSecond: () => void
}) {
  const first = firstFit.earlier.pageSize
  const middle = firstFit.later.pageSize
  const last = secondFit.later.pageSize
  const verifiedMiddle = middle.x === secondFit.earlier.pageSize.x && middle.y === secondFit.earlier.pageSize.y
  if (!verifiedMiddle) return <p role="alert" className="text-sm text-destructive">The middle sheet has inconsistent preview dimensions. No chain was drawn.</p>
  const frame = sheetChainViewBox(first, [{ size: middle, alignment: firstFit.alignment }, { size: last, alignment: composed }])
  const counts = [firstFit, secondFit].map((fit) => adjacentSheetOverlapPt2(fit.earlier.pageSize, fit.later.pageSize, fit.alignment))
  const matrix = (fit: PdfRigidAlignment, height: number) => `matrix(${revisionSvgMatrix(fit, first.y, height).join(' ')})`
  return <section aria-label="Three-sheet review" className="space-y-2">
    <svg role="img" aria-label="Three-sheet stitched PDF preview" viewBox={frame.join(' ')} className="block h-auto max-h-[45vh] w-full overflow-hidden rounded-md border">
      <image href={firstFit.earlier.url} width={first.x} height={first.y} onError={clearFirst} />
      <image href={firstFit.later.url} width={middle.x} height={middle.y} transform={matrix(firstFit.alignment, middle.y)} onError={clearFirst} />
      <image href={secondFit.later.url} width={last.x} height={last.y} transform={matrix(composed, last.y)} onError={clearSecond} />
      <g fill="none" stroke="var(--mutiny-selection)" strokeDasharray="4 2" vectorEffect="non-scaling-stroke">
        <rect width={first.x} height={first.y} />
        <rect width={middle.x} height={middle.y} transform={matrix(firstFit.alignment, middle.y)} />
        <rect width={last.x} height={last.y} transform={matrix(composed, last.y)} />
      </g>
    </svg>
    <ul className="space-y-1 text-sm">
      {[firstFit, secondFit].map((fit, i) => <li key={i}>
        Seam {i + 1}: {fit.seam.status === 'mismatch' ? 'mismatch' : 'within tolerance'}. Offset {fit.seam.offsetPt.toFixed(2)} points. Paper overlap {counts[i]?.toFixed(2)} square points.
      </li>)}
    </ul>
    <p className="text-xs text-muted-foreground">Each seam tests one corresponding feature. Paper overlap is not overlap of measured model features. This preview does not edit sources or quantities.</p>
  </section>
}

function ComparePair({ projectId, earlier, later, adjacent, capture, included }: {
  readonly projectId: string; readonly earlier: PinnedPdfRevision; readonly later: PinnedPdfRevision
  readonly adjacent: boolean
  readonly capture?: (fit?: ChainFit) => void; readonly included?: boolean
}) {
  const port = useEditorHost().data.underlays
  const [loaded, setLoaded] = useState<Loaded>({ state: 'loading' })
  const [earlierAnchors, setEarlierAnchors] = useState<readonly Vec2[]>([])
  const [laterAnchors, setLaterAnchors] = useState<readonly Vec2[]>([])
  const [firstSeam, setFirstSeam] = useState<Vec2>()
  const [secondSeam, setSecondSeam] = useState<Vec2>()
  const [checkRevision, setCheckRevision] = useState(false)
  const [landmark, setLandmark] = useState<CorrespondenceFields>()
  const [layer, setLayer] = useState<'blend' | 'earlier' | 'later'>('blend')
  const firstSide = adjacent ? 'First' : 'Earlier'
  const secondSide = adjacent ? 'Second' : 'Later'
  useEffect(() => {
    const request = new AbortController()
    const urls: string[] = []
    setLoaded({ state: 'loading' })
    capture?.()
    setEarlierAnchors([])
    setLaterAnchors([])
    setFirstSeam(undefined)
    setSecondSeam(undefined)
    setCheckRevision(false)
    setLandmark(undefined)
    function open(revision: PinnedPdfRevision, side: PageSide) {
      return readPinnedPdfRevision(port, projectId, revision, request.signal).catch((err: unknown) => {
        throw new Error(`${side} ${adjacent ? 'sheet' : 'revision'} unavailable. ${err instanceof Error ? err.message : 'Its pinned preview could not be verified.'}`)
      })
    }
    void Promise.all([open(earlier, firstSide), open(later, secondSide)]).then(([a, b]) => {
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
  }, [port, projectId, earlier, later, firstSide, secondSide, adjacent, capture])

  if (loaded.state === 'loading') return <p role="status" className="text-sm">{adjacent ? 'Seam not checked. Verifying the two saved sheets…' : 'Verifying the two saved revisions…'}</p>
  if (loaded.state === 'unavailable') return <Alert variant="destructive">
    <AlertTitle>Comparison unavailable</AlertTitle><AlertDescription>{adjacent && 'Seam not checked. '}{loaded.reason} No other source was substituted.</AlertDescription>
  </Alert>
  const ea = { anchors: earlierAnchors, pageSize: loaded.earlier.pageSize }, la = { anchors: laterAnchors, pageSize: loaded.later.pageSize }
  const alignment = alignPdfRevisionAnchors(ea, la)
  const seam = (adjacent || checkRevision) && typeof alignment !== 'string'
    ? checkSheetSeam({ ...ea, seam: firstSeam }, { ...la, seam: secondSeam }, alignment) : undefined
  const draft = landmark && correspondenceDraft(landmark)
  const correspondence = draft && reviewPdfRevisionCorrespondence({ ...ea, seam: firstSeam }, { ...la, seam: secondSeam }, draft)
  const reviewedRegion = draft?.region
  const showRegion = reviewedRegion && reviewedRegion.min.x < reviewedRegion.max.x && reviewedRegion.min.y < reviewedRegion.max.y
    && onPdfPage(reviewedRegion.min, ea.pageSize) && onPdfPage(reviewedRegion.max, ea.pageSize)
  const { x: width, y: height } = loaded.earlier.pageSize
  const destination = {
    nameChanged: earlier.source.name !== later.source.name,
    pageChanged: earlier.source.page !== later.source.page,
    locatorChanged: earlier.source.provider !== later.source.provider || earlier.source.ref !== later.source.ref,
  }
  function failedImage(side: PageSide) {
    capture?.()
    setLoaded({ state: 'unavailable', reason: `${side} ${adjacent ? 'sheet' : 'revision'} unavailable. Its verified preview could not be displayed.` })
  }
  function pageName({ source }: PinnedPdfRevision) {
    return adjacent ? `${source.name} · page ${source.page}` : source.name
  }
  function fitAgain(side: PageSide, points: readonly Vec2[]) {
    capture?.()
    if (side === firstSide) setEarlierAnchors(points)
    else setLaterAnchors(points)
    setFirstSeam(undefined)
    setSecondSeam(undefined)
    setLandmark(undefined)
  }
  function download() {
    if (typeof alignment === 'string') return
    // This is a local review record, never accepted model or measurement evidence.
    const pair = {
      earlier: { source: pdfRevisionSourceReceipt(earlier.source), ...ea },
      later: { source: pdfRevisionSourceReceipt(later.source), ...la },
    }
    const receipt = adjacent ? {
      schema: 'mutiny.pdf-adjacent-sheet-seam/1', status: 'comparison-only', units: 'PDF points from lower left',
      first: { ...pair.earlier, seamPoint: firstSeam }, second: { ...pair.later, seamPoint: secondSeam },
      secondToFirst: alignment, seam, seamTolerancePt: SHEET_SEAM_TOLERANCE_PT,
    } : {
      schema: 'mutiny.pdf-revision-alignment/1', status: 'comparison-only', units: 'PDF points from lower left',
      ...pair, laterToEarlier: alignment, destination,
      ...(checkRevision ? { independentControl: {
        earlierPoint: firstSeam, laterPoint: secondSeam, result: seam, tolerancePt: SHEET_SEAM_TOLERANCE_PT,
      } } : {}),
      ...(draft?.name && correspondence ? { landmarkCorrespondence: {
        scope: 'one_reviewer_selected_landmark', ...draft, result: correspondence, tolerancePt: SHEET_SEAM_TOLERANCE_PT,
      } } : {}),
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2) + '\n'], { type: 'application/json' }))
    const link = document.createElement('a')
    link.href = url
    link.download = adjacent ? 'pdf-adjacent-sheet-seam.json' : 'pdf-revision-alignment.json'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const matrix = typeof alignment === 'string' ? '' : `matrix(${revisionSvgMatrix(alignment, height, la.pageSize.y).join(' ')})`
  const viewBox = adjacent && typeof alignment !== 'string'
    ? adjacentSheetViewBox(ea.pageSize, la.pageSize, alignment).join(' ') : `0 0 ${width} ${height}`
  return <>
    <div className="grid gap-3 sm:grid-cols-2">
      <AnchorPage side={firstSide} page={loaded.earlier} name={pageName(earlier)} anchors={earlierAnchors}
        onAnchors={(points) => fitAgain(firstSide, points)} onImageError={() => failedImage(firstSide)}
        seam={seam ? { point: firstSeam, setPoint: (point) => { capture?.(); setFirstSeam(point); setLandmark(undefined) }, label: adjacent ? 'seam point' : 'check point' } : undefined} />
      <AnchorPage side={secondSide} page={loaded.later} name={pageName(later)} anchors={laterAnchors}
        onAnchors={(points) => fitAgain(secondSide, points)} onImageError={() => failedImage(secondSide)}
        seam={seam ? { point: secondSeam, setPoint: (point) => { capture?.(); setSecondSeam(point); setLandmark(undefined) }, label: adjacent ? 'seam point' : 'check point' } : undefined} />
    </div>
    {typeof alignment === 'string' ? <p role="status" className="text-sm">{alignment}{adjacent && ' Seam not checked.'}</p> : <>
      <div className="flex flex-wrap items-center gap-2">
        <NativeSelect aria-label="Aligned preview layers" value={layer} onChange={(e) => {
          const value = e.target.value
          if (value === 'blend' || value === 'earlier' || value === 'later') setLayer(value)
        }}>
          <option value="blend">{adjacent ? 'Both sheets' : 'Blend both revisions'}</option>
          <option value="earlier">{firstSide} only</option><option value="later">{secondSide} only</option>
        </NativeSelect>
        {!adjacent && <Button size="sm" variant="outline" aria-pressed={checkRevision} onClick={() => {
          setCheckRevision(!checkRevision); setFirstSeam(undefined); setSecondSeam(undefined); setLandmark(undefined)
        }}>Check independent revision point</Button>}
        {!adjacent && <Button size="sm" variant="outline" aria-pressed={Boolean(landmark)}
          onClick={() => setLandmark(landmark ? undefined : initialCorrespondenceFields)}>Review landmark correspondence</Button>}
        <Button size="sm" variant="outline" onClick={download}>{adjacent ? 'Download seam review' : 'Download alignment review'}</Button>
        {capture && <Button size="sm" variant="outline" disabled={!seam || seam.status === 'not-checked' || included}
          onClick={() => { if (seam && seam.status !== 'not-checked') capture({ earlier: loaded.earlier, later: loaded.later, alignment, seam }) }}>
          {included ? 'Fit included' : 'Include checked fit'}
        </Button>}
      </div>
      <svg role="img" aria-label={adjacent ? 'Stitched PDF sheet preview' : 'Aligned PDF revision preview'} viewBox={viewBox} className="block h-auto max-h-[45vh] w-full overflow-hidden rounded-md border">
        {layer !== 'later' && <image href={loaded.earlier.url} width={width} height={height} preserveAspectRatio="none" onError={() => failedImage(firstSide)} />}
        {layer !== 'earlier' && <image href={loaded.later.url} width={loaded.later.pageSize.x} height={loaded.later.pageSize.y}
          preserveAspectRatio="none" transform={matrix} opacity={!adjacent && layer === 'blend' ? 0.5 : 1} onError={() => failedImage(secondSide)} />}
        <AnchorMarks anchors={ea.anchors} page={ea.pageSize} />
        {!adjacent && checkRevision && <>
          {layer !== 'later' && firstSeam && <SeamMark point={firstSeam} page={ea.pageSize} label="C1" />}
          {layer !== 'earlier' && secondSeam && <g transform={matrix}><SeamMark point={secondSeam} page={la.pageSize} label="C2" /></g>}
        </>}
        {!adjacent && draft && <>
          {showRegion && <rect x={reviewedRegion.min.x} y={height - reviewedRegion.max.y} width={reviewedRegion.max.x - reviewedRegion.min.x}
            height={reviewedRegion.max.y - reviewedRegion.min.y} fill="none" stroke="var(--mutiny-selection)" strokeDasharray="4 2" vectorEffect="non-scaling-stroke" />}
          {layer !== 'later' && draft.earlier && onPdfPage(draft.earlier, ea.pageSize) && <SeamMark point={draft.earlier} page={ea.pageSize} label="E" />}
          {layer !== 'earlier' && draft.later && onPdfPage(draft.later, la.pageSize) && <g transform={matrix}><SeamMark point={draft.later} page={la.pageSize} label="L" /></g>}
        </>}
        {adjacent && <>
          {layer !== 'later' && <rect width={width} height={height} fill="none" stroke="var(--mutiny-selection)" vectorEffect="non-scaling-stroke" />}
          {layer !== 'earlier' && <rect width={la.pageSize.x} height={la.pageSize.y} transform={matrix} fill="none" stroke="var(--mutiny-selection)" strokeDasharray="4 2" vectorEffect="non-scaling-stroke" />}
          {layer !== 'later' && firstSeam && <SeamMark point={firstSeam} page={ea.pageSize} label="S1" />}
          {layer !== 'earlier' && secondSeam && <g transform={matrix}><SeamMark point={secondSeam} page={la.pageSize} label="S2" /></g>}
        </>}
      </svg>
      <p className="text-sm">{adjacent ? 'Alignment fit, second to first' : 'Later to earlier'}: {alignment.angleDeg.toFixed(2)}° rotation · {alignment.translation.x.toFixed(2)}, {alignment.translation.y.toFixed(2)} PDF points from the lower left. Second alignment anchor offset {alignment.secondAnchorResidual.toFixed(2)} points.</p>
      {!adjacent && <p className="text-sm">
        {destination.nameChanged ? 'Name changed. ' : 'Name unchanged. '}
        {destination.pageChanged ? 'Page number changed. ' : 'Page number unchanged. '}
        {destination.locatorChanged ? 'Source location changed.' : 'Source location unchanged.'}
      </p>}
      {seam && !adjacent && <>
        <p role="status" className="text-sm">{seam.status === 'not-checked' ?
          seam.reason === 'near-fit-points' ? `Independent control not checked. Pick a point at least ${SHEET_SEAM_ANCHOR_CLEARANCE_PT} PDF points from each fit anchor.` :
            'Independent control not checked. Pick the same distinct point on both revisions.' :
          `Independent control ${seam.status === 'mismatch' ? 'mismatch' : 'within tolerance'}. Offset ${seam.offsetPt.toFixed(2)} PDF points.`}</p>
        <p className="text-xs text-muted-foreground">A matching control does not establish that the sheets are unchanged or that they are revisions of the same work.</p>
      </>}
      {landmark && correspondence && !adjacent && <PdfRevisionCorrespondence fields={landmark} onChange={setLandmark} result={correspondence} />}
      {seam && adjacent ? <>
        <p role="status" className="text-sm">{seam.status === 'not-checked' ? `Seam not checked. ${seam.reason === 'near-fit-points'
          ? `Pick a seam feature at least ${SHEET_SEAM_ANCHOR_CLEARANCE_PT} PDF points from both fit anchors on each sheet.`
          : seam.reason === 'outside-page' ? 'The seam points must be on their own sheets.' : 'Pick the same independent seam feature on both sheets.'}`
          : `${seam.status === 'mismatch' ? 'Seam mismatch' : 'Seam point within tolerance'}. Offset ${seam.offsetPt.toFixed(2)} PDF points (rounded). Tolerance ${SHEET_SEAM_TOLERANCE_PT} PDF point.`}</p>
        <p className="text-xs text-muted-foreground">This tests one corresponding feature, not the whole seam or page. The preview does not join source PDFs or change measurements.</p>
      </> : <p className="text-xs text-muted-foreground">The overlay is clipped to the earlier page. Two matching anchors only guide inspection. They do not prove that the rest of the pages match.</p>}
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

function SeamMark({ point, page, label }: { readonly point: Vec2; readonly page: Vec2; readonly label: string }) {
  const radius = Math.min(page.x, page.y) / 35
  const { x, y } = point
  return <g>
    <path d={`M${x - radius} ${page.y - y}h${radius * 2}M${x} ${page.y - y - radius}v${radius * 2}`}
      fill="none" stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
    <text x={x + radius} y={page.y - y - radius} fill="var(--mutiny-selection)" fontSize={radius * 1.6}>{label}</text>
  </g>
}

function AnchorPage({ side, page, name, anchors, onAnchors, onImageError, seam }: {
  readonly side: PageSide; readonly page: OpenPage; readonly name: string; readonly anchors: readonly Vec2[]
  readonly onAnchors: (points: readonly Vec2[]) => void; readonly onImageError: () => void
  readonly seam?: { readonly point?: Vec2; readonly setPoint: (point?: Vec2) => void; readonly label: 'seam point' | 'check point' }
}) {
  const [x, setX] = useState('')
  const [y, setY] = useState('')
  const point = { x: Number(x), y: Number(y) }
  const filled = anchors.length >= 2
  const pickingSeam = filled && Boolean(seam && !seam.point)
  const checkLabel = seam?.label ?? 'seam point'
  const capitalCheckLabel = checkLabel === 'seam point' ? 'Seam point' : 'Check point'
  const picking = !filled || pickingSeam
  function pick(p: Vec2) {
    if (!onPdfPage(p, page.pageSize)) return
    if (!filled) onAnchors([...anchors, p])
    else if (pickingSeam) seam?.setPoint(p)
    if (picking && seam) { setX(''); setY('') }
    else if (picking && (side === 'First' || side === 'Second')) { setX(''); setY('') }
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
      <img className={`block w-full ${picking ? 'cursor-crosshair' : ''}`} src={page.url} alt={`${side} verified PDF preview`} onClick={click} onError={onImageError} draggable={false} />
      <svg aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" viewBox={`0 0 ${page.pageSize.x} ${page.pageSize.y}`} preserveAspectRatio="none">
        <AnchorMarks anchors={anchors} page={page.pageSize} />
        {seam?.point && <SeamMark point={seam.point} page={page.pageSize} label="S" />}
      </svg>
    </div>
    <p className="text-xs text-muted-foreground">{pickingSeam ? `Pick the independent ${checkLabel} in the preview or enter PDF points from the lower left.`
      : seam?.point ? `${capitalCheckLabel} picked.`
        : filled ? 'Both anchors picked.' : `Pick anchor ${anchors.length + 1} in the preview or enter PDF points from the lower left.`}</p>
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label={`${side} ${pickingSeam ? checkLabel : 'anchor'} x`} type="number" step="any" placeholder="Page x" className="w-24" value={x} onChange={(e) => setX(e.target.value)} />
      <Input aria-label={`${side} ${pickingSeam ? checkLabel : 'anchor'} y`} type="number" step="any" placeholder="Page y" className="w-24" value={y} onChange={(e) => setY(e.target.value)} />
      <Button size="sm" variant="outline" aria-label={`Add ${side.toLowerCase()} ${pickingSeam ? checkLabel : 'anchor'}`} disabled={!picking || !x || !y || !onPdfPage(point, page.pageSize)} onClick={() => pick(point)}>{pickingSeam ? `Add ${checkLabel}` : 'Add anchor'}</Button>
      {seam?.point && <Button size="sm" variant="ghost" aria-label={`Clear ${side.toLowerCase()} ${checkLabel}`} onClick={() => seam.setPoint(undefined)}>Clear {checkLabel}</Button>}
      <Button size="sm" variant="ghost" aria-label={`Undo ${side.toLowerCase()} anchor`} disabled={!anchors.length} onClick={() => onAnchors(anchors.slice(0, -1))}>Undo anchor</Button>
    </div>
  </div>
}
