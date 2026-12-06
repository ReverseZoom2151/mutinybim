'use client'

import { useMemo, useState, type MouseEvent, type ReactNode } from 'react'
import type { DrawingUnderlay, Vec2 } from '@permitzip/bim-kernel'
import { normalizedToSource } from '../../contracts/bim/underlays/formats'
import { Badge } from '../../ui/badge'
import { Button } from '../../ui/button'
import { Input } from '../../ui/input'
import { onPdfPage, type PdfRigidAlignment } from './pdf-revision-pair'
import { MAX_PDF_CHANGE_REGIONS, pdfChangeRegion, reviewPdfRevisionImpact, type PdfChangeRegion, type PdfImpactReview } from './pdf-revision-impact'

interface ImpactProps {
  readonly underlays: readonly DrawingUnderlay[]
  readonly earlierKey: string
  readonly earlierSize: Vec2
  readonly later: { readonly url: string; readonly pageSize: Vec2 }
  readonly alignment: PdfRigidAlignment
  readonly onImageError: () => void
  readonly onDownload: (regions: readonly PdfChangeRegion[], review: PdfImpactReview) => void
  readonly onKeep?: (regions: readonly PdfChangeRegion[], review: PdfImpactReview) => void
  readonly renderCarry?: (regions: readonly PdfChangeRegion[], review: PdfImpactReview) => ReactNode
}

export function PdfRevisionImpact(props: ImpactProps) {
  const [approved, approve] = useState(false)
  return <section aria-label="Review measurement impact" className="space-y-2 border-t pt-3">
    <h4 className="font-medium">Review measurement impact</h4>
    {!approved ? <>
      <p className="text-sm text-muted-foreground">Check the overlay first. Only use this alignment if the two marked features correspond.</p>
      <Button size="sm" variant="outline" onClick={() => approve(true)}>Use this alignment to review changes</Button>
    </> : <MarkedChanges {...props} />}
  </section>
}

function MarkedChanges({ underlays, earlierKey, earlierSize, later, alignment, onImageError, onDownload, onKeep, renderCarry }: ImpactProps) {
  const [regions, setRegions] = useState<readonly PdfChangeRegion[]>([])
  const [first, setFirst] = useState<Vec2>()
  const [warning, setWarning] = useState('')
  const [x, setX] = useState('')
  const [y, setY] = useState('')
  const laterSize = later.pageSize
  const { x: width, y: height } = laterSize
  const point = { x: Number(x), y: Number(y) }
  const full = regions.length >= MAX_PDF_CHANGE_REGIONS
  const review = useMemo(() => reviewPdfRevisionImpact({ underlays, earlierKey, earlierSize, laterSize, alignment, regions }),
    [underlays, earlierKey, earlierSize, laterSize, alignment, regions])

  function pick(p: Vec2) {
    if (full || !onPdfPage(p, laterSize)) return
    if (!first) { setFirst(p); setWarning(''); return }
    const region = pdfChangeRegion(first, p, laterSize)
    if (!region) { setWarning('Choose a second corner at least one PDF point away in both directions.'); return }
    setRegions([...regions, region]); setFirst(undefined); setWarning('')
  }
  function click(event: MouseEvent<SVGSVGElement>) {
    const b = event.currentTarget.getBoundingClientRect()
    if (b.width > 0 && b.height > 0)
      pick(normalizedToSource({ x: (event.clientX - b.left) / b.width, y: (event.clientY - b.top) / b.height }, width, height))
  }
  return <>
    <p className="text-sm">Mark changed areas on the later page, including where removed items used to be. This checks only the marked rectangles against measurements accepted on the earlier page.</p>
    <p className="text-xs text-muted-foreground">Use opposite corners or enter PDF points from the lower left. No overlap does not clear a measurement for reuse.</p>
    <svg role="img" aria-label="Later PDF for marking changed regions" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none"
      className={`block h-auto max-h-[45vh] w-full rounded-md border ${full ? '' : 'cursor-crosshair'}`} onClick={click}>
      <image href={later.url} width={width} height={height} preserveAspectRatio="none" onError={onImageError} />
      {regions.map(({ min, max }, i) => <g key={i}>
        <rect x={min.x} y={height - max.y} width={max.x - min.x} height={max.y - min.y} fill="var(--mutiny-selection)" fillOpacity={0.22}
          stroke="var(--mutiny-selection)" strokeWidth={2} vectorEffect="non-scaling-stroke" />
        <text x={min.x} y={height - max.y} fill="var(--mutiny-selection)" fontSize={Math.min(width, height) / 22}>{i + 1}</text>
      </g>)}
      {first && <circle cx={first.x} cy={height - first.y} r={Math.min(width, height) / 55} fill="var(--mutiny-selection)" />}
    </svg>
    <div className="flex flex-wrap items-center gap-2">
      <Input aria-label="Change corner x" type="number" step="any" placeholder="Page x" className="w-24" value={x} onChange={(e) => setX(e.target.value)} />
      <Input aria-label="Change corner y" type="number" step="any" placeholder="Page y" className="w-24" value={y} onChange={(e) => setY(e.target.value)} />
      <Button size="sm" variant="outline" disabled={full || !x || !y || !onPdfPage(point, laterSize)} onClick={() => pick(point)}>Pick change corner</Button>
      <Button size="sm" variant="ghost" disabled={!first && regions.length === 0} onClick={() => {
        if (first) setFirst(undefined)
        else setRegions(regions.slice(0, -1))
        setWarning('')
      }}>{first ? 'Cancel first corner' : 'Remove last change'}</Button>
    </div>
    <p role="status" className="text-sm">{warning || (full ? 'Change limit reached.' : first ? 'Pick the opposite corner.' : 'Pick the first corner.')} {regions.length} of {MAX_PDF_CHANGE_REGIONS} regions marked.</p>
    {review.status !== 'review' ? <p className="text-sm">Measurement impact not checked. Mark at least one valid region.</p> : <>
      {review.limited && <p role="status" className="text-sm">Partial review. The scan limit was reached. Unlisted measurements were not checked.</p>}
      {review.rows.length === 0 ? <p className="text-sm">No accepted measurements from the exact earlier page in the scanned records.</p> : <ul className="space-y-2">
        {review.rows.map((row) => <li key={JSON.stringify([row.underlayId, row.measurementId])} className="flex flex-wrap items-baseline gap-2 rounded-md border p-2 text-sm">
          <strong>{row.label}</strong><span className="text-muted-foreground">{row.kind}</span>
          {row.status === 'fresh-review' ? <><Badge variant="destructive">Fresh review needed</Badge><span>Touches or is near {row.regions.length === 1 ? 'region' : 'regions'} {row.regions.join(', ')}.</span></>
            : row.status === 'no-marked-overlap' ? <Badge variant="outline">No marked overlap · not cleared</Badge>
              : <><Badge variant="outline">Not checked</Badge><span>{row.reason === 'saved-geometry' ? 'Saved geometry could not be placed.' :
                row.reason === 'area-contours' ? 'All area outlines and deductions could not be verified on both pages.' : 'Not fully on the later page.'}</span></>}
        </li>)}
      </ul>}
      <Button size="sm" variant="outline" disabled={Boolean(first)} onClick={() => onDownload(regions, review)}>Download measurement impact review</Button>
      {onKeep && <Button size="sm" variant="outline" disabled={Boolean(first) || review.limited} onClick={() => onKeep(regions, review)}>Keep pair in impact set</Button>}
      {!first && !review.limited ? renderCarry?.(regions, review) : null}
    </>}
    <p className="text-xs text-muted-foreground">The impact review alone does not change previous acceptance or move measurements to the later revision.</p>
  </>
}
