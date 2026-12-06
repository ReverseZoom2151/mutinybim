'use client'

import { Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { SHEET_SEAM_ANCHOR_CLEARANCE_PT } from './pdf-adjacent-seam'
import type { CorrespondenceDraft, CorrespondenceOutcome, CorrespondenceStatement } from './pdf-revision-correspondence'

const coordinateLabels = {
  minX: 'Reviewed area minimum x', minY: 'Reviewed area minimum y', maxX: 'Reviewed area maximum x', maxY: 'Reviewed area maximum y',
  earlierX: 'Earlier landmark x', earlierY: 'Earlier landmark y', laterX: 'Later landmark x', laterY: 'Later landmark y',
} as const
type Coordinate = keyof typeof coordinateLabels
export type CorrespondenceFields = Readonly<Record<Coordinate | 'name', string>> & { readonly statement: CorrespondenceStatement }
export const initialCorrespondenceFields: CorrespondenceFields = {
  name: '', statement: 'unresolved', minX: '', minY: '', maxX: '', maxY: '', earlierX: '', earlierY: '', laterX: '', laterY: '',
}

export function correspondenceDraft(fields: CorrespondenceFields): CorrespondenceDraft {
  function point(xKey: Coordinate, yKey: Coordinate) {
    const x = Number(fields[xKey]), y = Number(fields[yKey])
    return fields[xKey].trim() && fields[yKey].trim() && Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined
  }
  const min = point('minX', 'minY'), max = point('maxX', 'maxY')
  return {
    name: fields.name.trim(), statement: fields.statement, region: min && max ? { min, max } : undefined,
    earlier: fields.statement === 'same_landmark' ? point('earlierX', 'earlierY') : undefined, later: point('laterX', 'laterY'),
  }
}

const statements = {
  unresolved: 'Not sure which landmark corresponds',
  same_landmark: 'I verified the same landmark on both pages',
  earlier_absence_reviewed: 'I checked the area and found no earlier landmark',
  possible_duplicate: 'There may be duplicate landmarks',
} as const

const reasons = {
  unchecked_alignment: 'Check the alignment against an independent control first.',
  control_on_fit_line: `Choose an independent control at least ${SHEET_SEAM_ANCHOR_CLEARANCE_PT} PDF points off the line between the anchors on each page.`,
  scope_outside_common_view: 'Enter a positive rectangle fully visible on both aligned pages.',
  missing_landmark: 'Name this landmark and enter its selected positions.',
  unresolved_correspondence: 'The two locations have not been identified as the same landmark.',
  possible_duplicate: 'A possible duplicate makes the correspondence unclear.',
  landmark_outside_scope: 'The landmark positions must be inside the reviewed area.',
  landmark_reuses_alignment_control: 'Choose a landmark separate from the fit anchors and independent control.',
  displacement_near_tolerance: 'The displacement is too close to the tolerance given the alignment residual.',
} as const

export function PdfRevisionCorrespondence({ fields, onChange, result }: {
  readonly fields: CorrespondenceFields
  readonly onChange: (fields: CorrespondenceFields) => void
  readonly result: CorrespondenceOutcome
}) {
  function coordinates(keys: readonly Coordinate[]) {
    return keys.map((key) => <Label key={key} className="min-w-0 flex-col items-start gap-1">
      {coordinateLabels[key]}
      <Input type="number" step="any" value={fields[key]} onChange={(e) => onChange({ ...fields, [key]: e.target.value })} />
    </Label>)
  }
  return <section aria-label="Landmark review" className="space-y-2">
    <p className="text-sm text-muted-foreground">Review one landmark in a rectangle visible on both pages. Enter coordinates in PDF points from the lower left. Set the area in the earlier page’s coordinates and each landmark in its own page’s coordinates.</p>
    <div className="grid gap-2 sm:grid-cols-2">
      <Label className="min-w-0 flex-col items-start gap-1">Landmark name
        <Input maxLength={120} value={fields.name} onChange={(e) => onChange({ ...fields, name: e.target.value })} />
      </Label>
      <Label className="min-w-0 flex-col items-start gap-1">Reviewer observation
        <NativeSelect value={fields.statement} onChange={(e) => {
          const value = e.target.value
          if (Object.hasOwn(statements, value)) onChange({ ...fields, statement: value as CorrespondenceStatement, earlierX: '', earlierY: '', laterX: '', laterY: '' })
        }}>
          {Object.entries(statements).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </NativeSelect>
      </Label>
    </div>
    <div className="grid gap-2 sm:grid-cols-4">{coordinates(['minX', 'minY', 'maxX', 'maxY'])}</div>
    {fields.statement === 'same_landmark' && <div className="grid gap-2 sm:grid-cols-2">{coordinates(['earlierX', 'earlierY'])}</div>}
    {(fields.statement === 'same_landmark' || fields.statement === 'earlier_absence_reviewed') &&
      <div className="grid gap-2 sm:grid-cols-2">{coordinates(['laterX', 'laterY'])}</div>}
    <p role="status" className="text-sm">{result.state === 'indeterminate' ? `Indeterminate. ${reasons[result.reason]}`
      : result.state === 'new' ? 'New in the reviewed area, based on the reviewer’s earlier-absence observation.'
        : `${result.state === 'moved' ? 'Moved' : 'Unchanged location within tolerance'}. Offset ${result.displacementPt.toFixed(2)} PDF points.`}</p>
    <p className="text-xs text-muted-foreground">This records a reviewer’s observation, not automatic object identity, a comparison of the whole page, or an accepted measurement.</p>
  </section>
}
