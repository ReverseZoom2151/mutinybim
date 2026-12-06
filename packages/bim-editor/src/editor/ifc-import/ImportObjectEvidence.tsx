'use client'

import { useId, useState } from 'react'
import { parseBranchModelId } from '@permitzip/bim-kernel'
import { Alert, AlertDescription, Button, Field, Input, Label, NativeSelect } from '@permitzip/bim-ui'
import { convert } from '@permitzip/bim-units'
import type { ImportObjectEvidenceView } from '../../contracts/building-model/ifc-import/contract'

const PAGE_SIZE = 8
const OUTCOME = { converted: 'Converted', linked: 'Still linked', unreadable: 'Unreadable' } as const
type EvidenceRow = ImportObjectEvidenceView['rows'][number]
type FieldCheck = NonNullable<Extract<EvidenceRow, { outcome: 'converted' }>['fieldChecks']>[number]
type RepairPreview = NonNullable<Extract<EvidenceRow, { outcome: 'converted' }>['repairPreview']>
const FIELD_OUTCOME = { preserved: 'Preserved', changed: 'Changed', unread: 'Unread', 'not-carried': 'Not carried' } as const
const formatLength = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6, useGrouping: false })

function fieldValue(value: FieldCheck['sourceValue'], whenMissing: string): string {
  if (value === null) return whenMissing
  if (value.kind === 'boolean') return value.value ? 'Yes' : 'No'
  return `${formatLength.format(value.value)} ${value.unit}`
}

function FieldChecks({ fields }: { readonly fields: readonly FieldCheck[] | undefined }) {
  if (!fields?.length) return <p className="text-xs text-(--mutiny-muted)">Field fidelity wasn&apos;t checked for this object.</p>
  return (
    <div className="flex flex-col gap-1">
      <p className="font-medium">Fields checked at import</p>
      <p className="text-xs text-(--mutiny-muted)">Only the fields listed here were checked. Conversion alone doesn&apos;t check geometry, relationships or other fields.</p>
      <table className="w-full table-fixed text-left text-xs" aria-label="Fields checked at import">
        <thead>
          <tr><th scope="col" className="w-2/5">Field</th><th scope="col">IFC</th><th scope="col">Branch</th><th scope="col">Result</th></tr>
        </thead>
        <tbody>
          {fields.map((field, i) => (
            <tr key={i} className="border-t border-(--mutiny-border) align-top">
              <th scope="row" className="py-1 pr-1 font-medium">
                {field.label}
                <span className="block break-words font-normal text-(--mutiny-muted)">{field.sourceField}</span>
              </th>
              <td className="py-1 pr-1">{fieldValue(field.sourceValue, 'Not read')}</td>
              <td className="py-1 pr-1">{fieldValue(field.branchValue, 'Not stored')}</td>
              <td className="py-1">{FIELD_OUTCOME[field.outcome]}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

type ApplyPlacementRepair = (elementId: string, preview: RepairPreview) => Promise<number>

function PlacementRepairPreview({ repair, onApply }: { readonly repair: RepairPreview; readonly onApply?: () => Promise<number> }) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<number>()
  const [problem, setProblem] = useState<string>()
  const id = useId()
  async function apply() {
    if (!onApply || saved !== undefined || saving) return
    setSaving(true)
    setProblem(undefined)
    try { setSaved(await onApply()) }
    catch (error) { setProblem(error instanceof Error ? error.message : "The app did not confirm that the repair was saved.") }
    finally { setSaving(false) }
  }
  const slab = repair.kind === 'slab-top'
  const face = slab ? 'Top' : 'Base'
  const length = (value: number) => `${formatLength.format(value)} ${repair.unit}`
  return (
    <div className="flex flex-col items-start gap-2">
      <Button type="button" variant="outline" size="sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        {slab ? "Preview restoring the slab top" : "Preview restoring the wall base"}
      </Button>
      {open && (
        <div id={id} className="flex flex-col gap-1">
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
            <dt>{face} in proposal at Rev {repair.revision}</dt><dd>{length(repair.currentElevation)}</dd>
            <dt>{face} measured in linked IFC</dt><dd>{length(repair.sourceElevation)}</dd>
            <dt>{face} offset from level</dt>
            <dd>{length(repair.offsetAboveLevel)} {!slab && <span className="text-xs text-(--mutiny-muted)">({convert(repair.offsetAboveLevel, 'mm', 'in').toFixed(4)}&quot; in Properties)</span>}</dd>
          </dl>
          {saved !== undefined ? <p role="status" className="text-sm">Saved one {slab ? 'slab-top' : 'wall-base'} repair on this proposal at Rev {saved}. Main and the linked IFC did not change.</p> : <>
            <p className="text-xs text-(--mutiny-muted)">
              This checked one {slab ? 'slab' : 'wall'} at the imported revision. The preview does not edit the proposal or the linked file.
              {onApply ? ' Apply only if this change is right for this branch. Main and the linked IFC will stay unchanged.'
                : slab ? ' To make the change, open the branch and review this slab’s area placement.'
                  : ' To make the change, open the branch, find this wall, and review Base offset in Properties.'}
            </p>
            {onApply && <Button type="button" size="sm" onClick={() => void apply()} disabled={saving} className="self-start whitespace-normal">
              {saving ? (slab ? 'Saving the slab repair...' : 'Saving the wall repair...') : 'Apply reviewed repair to this branch'}
            </Button>}
            {problem && <Alert variant="destructive" role="alert"><AlertDescription>{problem}</AlertDescription></Alert>}
          </>}
        </div>
      )}
    </div>
  )
}

/** Source ids and outcomes of a finished proposal, distinct from the by-kind report above it. */
export function ImportObjectEvidence({ evidence, repairBranchId, onRepair, onRepairSlab }: {
  readonly evidence: ImportObjectEvidenceView
  readonly repairBranchId?: string | null
  readonly onRepair?: ApplyPlacementRepair
  readonly onRepairSlab?: ApplyPlacementRepair
}) {
  const controlId = useId()
  const searchId = useId()
  const outcomeId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [outcome, setOutcome] = useState('all')
  const [page, setPage] = useState(0)
  const [selected, setSelected] = useState<EvidenceRow | null>(null)
  const checkedRepair = selected?.outcome === 'converted' ? selected.repairPreview : undefined
  const search = query.trim()
  const matches = open ? evidence.rows.flatMap((row, index) =>
    (outcome === 'all' || row.outcome === outcome) && row.sourceId.includes(search) ? [{ row, index }] : [],
  ) : []
  const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1)
  const currentPage = Math.min(page, lastPage)

  if (evidence.total === 0) return null
  return (
    <div className="flex flex-col items-start gap-2">
      <Button type="button" variant="outline" aria-expanded={open} aria-controls={controlId} onClick={() => setOpen(!open)}>
        Inspect IFC objects
      </Button>
      {open && (
        <div id={controlId} className="flex w-full min-w-0 flex-col gap-2 rounded-(--mutiny-radius) border border-(--mutiny-border) p-2 text-sm">
          <p className="text-xs text-(--mutiny-muted)">
            {evidence.rows.length < evidence.total
              ? `Showing ${evidence.rows.length.toLocaleString()} of ${evidence.total.toLocaleString()} source objects. Search only covers the objects in this report.`
              : `${evidence.total.toLocaleString()} source ${evidence.total === 1 ? 'object' : 'objects'}.`}
          </p>
          <Field>
            <Label htmlFor={searchId}>Search by IFC GlobalId</Label>
            <Input id={searchId} value={query} onChange={(event) => {
              setQuery(event.target.value)
              setPage(0)
              setSelected(null)
            }} />
          </Field>
          <Field>
            <Label htmlFor={outcomeId}>Outcome</Label>
            <NativeSelect id={outcomeId} value={outcome} onChange={(event) => {
              setOutcome(event.target.value)
              setPage(0)
              setSelected(null)
            }}>
              <option value="all">All outcomes</option>
              {Object.entries(OUTCOME).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </NativeSelect>
          </Field>
          {matches.length === 0 && <p role="status">No objects in this report match your filters.</p>}
          {matches.length > 0 && (
            <ul className="flex flex-col gap-1">
              {matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(({ row, index }) => (
                <li key={index} className="min-w-0">
                  <Button type="button" variant={selected === row ? 'outline' : 'ghost'} size="sm" className="w-full justify-between" aria-pressed={selected === row} onClick={() => setSelected(row)}>
                    <span className="truncate font-(family-name:--mutiny-font-mono)">{row.sourceId}</span>
                    <span>{OUTCOME[row.outcome]}</span>
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {lastPage > 0 && (
            <div className="flex items-center justify-between gap-2">
              <Button type="button" variant="outline" size="sm" disabled={currentPage === 0} onClick={() => { setPage(currentPage - 1); setSelected(null) }}>Previous</Button>
              <span className="text-xs text-(--mutiny-muted)" role="status">Page {currentPage + 1} of {lastPage + 1}</span>
              <Button type="button" variant="outline" size="sm" disabled={currentPage === lastPage} onClick={() => { setPage(currentPage + 1); setSelected(null) }}>Next</Button>
            </div>
          )}
          {selected && (
            <div className="flex flex-col gap-1 border-t border-(--mutiny-border) pt-2 break-words" aria-live="polite">
              <p className="font-medium">{selected.name ?? selected.entity} · {OUTCOME[selected.outcome]}</p>
              <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
                <dt>IFC GlobalId</dt><dd className="font-(family-name:--mutiny-font-mono) break-all">{selected.sourceId}</dd>
                <dt>IFC class read</dt><dd>{selected.entity}</dd>
                {selected.outcome === 'converted' ? (
                  <>
                    <dt>MutinyBIM class</dt><dd>{selected.classLabel}</dd>
                    <dt>Branch element ID</dt><dd className="font-(family-name:--mutiny-font-mono) break-all">{selected.elementId}</dd>
                  </>
                ) : <><dt>Reason</dt><dd>{selected.reason}</dd></>}
              </dl>
              {selected.outcome === 'converted' && <FieldChecks fields={selected.fieldChecks} />}
              {selected.outcome === 'converted' && checkedRepair && repairBranchId &&
                parseBranchModelId(checkedRepair.branchModelId)?.branchId === repairBranchId && (
                <PlacementRepairPreview key={selected.elementId} repair={checkedRepair}
                  onApply={checkedRepair.kind === 'slab-top'
                    ? onRepairSlab && (() => onRepairSlab(selected.elementId, checkedRepair))
                    : onRepair && (() => onRepair(selected.elementId, checkedRepair))} />
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
