'use client'

import { useMemo, useState } from 'react'
import { Hammer, Undo2 } from 'lucide-react'
import { NativeSelect } from '@permitzip/bim-ui'
import { groupIdOf, isOrganized, organizationOf, phaseCreatedOf, phaseDemolishedOf, previewCreationPhase, previewGroupAssignment, type BimElement, type CreationPhaseReview, type GroupAssignmentReview, type ModelState } from '@permitzip/bim-kernel'
import { Button } from '../../ui/button'
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '../../ui/field'
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import type { SubmitCommand } from '../views-sheets/types'
import { exactGroupScopes } from './exact-group-scope'

const NOT_DEMOLISHED = 'none'
const MIXED = 'mixed'

interface Props {
  readonly model: ModelState
  /** What is selected: one element, or a run / branch / system / box selection. */
  readonly ids: readonly string[]
  readonly canEdit: boolean
  readonly blockedReason: string
  readonly submit: SubmitCommand
}

interface PendingReview<T> {
  readonly value: string
  readonly model: ModelState
  readonly selection: string
  readonly review: T
}

function common(values: readonly string[]): string {
  const first = values[0]
  return first !== undefined && values.every((v) => v === first) ? first : MIXED
}

function scopeWords(review: Extract<GroupAssignmentReview, { ok: true }>): string {
  const applies = review.command?.ids.length ?? 0
  const skipped = review.total - applies
  const reasons = [
    review.locked ? `${review.locked} locked` : null,
    review.unavailable ? `${review.unavailable} unavailable or not assignable` : null,
    review.unchanged ? `${review.unchanged} already in this group` : null,
  ].filter(Boolean).join(', ')
  return `Applies to ${applies} of ${review.total} selected. ${skipped} skipped${reasons ? ` (${reasons})` : ''}. Phases stay as they are.`
}

function creationPhaseWords(review: Extract<CreationPhaseReview, { ok: true }>): string {
  const applies = review.command?.ids.length ?? 0
  const reasons = [
    review.locked ? `${review.locked} locked` : null,
    review.unavailable ? `${review.unavailable} unavailable or not assignable` : null,
    review.unchanged ? `${review.unchanged} already in this phase` : null,
    review.phaseOrder ? `${review.phaseOrder} would be demolished before being built` : null,
  ].filter(Boolean).join(', ')
  const before = review.previous.slice(0, 4).map(({ name, count }) => `${name} (${count})`).join(', ')
  const more = review.previous.length > 4 ? ` and ${review.previous.length - 4} more phases` : ''
  return `Applies to ${applies} of ${review.total} selected. ${review.total - applies} skipped${reasons ? ` (${reasons})` : ''}. ${before ? `Built in before: ${before}${more}. ` : ''}New Built in: ${review.phaseName}. Groups and demolition phases stay as they are.`
}

/** Group and phases of the selection, with controls to change them. */
export function ElementOrganizationFields({ model, ids, canEdit, blockedReason, submit }: Props) {
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingReview<GroupAssignmentReview> | null>(null)
  const [pendingPhase, setPendingPhase] = useState<PendingReview<CreationPhaseReview> | null>(null)
  const [phaseNotice, setPhaseNotice] = useState<string | null>(null)
  const [scopeKey, setScopeKey] = useState('')
  const org = organizationOf(model)
  const distinct = useMemo(() => [...new Set(ids)], [ids])
  const bulk = distinct.length > 1
  const scopes = useMemo(() => bulk ? exactGroupScopes(model, distinct) : [], [bulk, distinct, model])
  const scope = bulk && scopeKey ? scopes.find((item) => item.key === scopeKey) : undefined
  const scopeUnavailable = bulk && Boolean(scopeKey) && !scope
  const scopedIds = scope?.ids ?? distinct
  const elements = distinct.map((id) => model.elements[id]).filter((el): el is BimElement => el !== undefined && isOrganized(el) && !('deleted' in el && el.deleted))
  if (elements.length === 0) return null
  const list = elements.map((el) => el.id)
  const what = elements.length === 1 ? 'it' : `these ${elements.length}`
  const included = scope ? new Set(scopedIds) : null
  const scopedElements = included ? elements.filter((el) => included.has(el.id)) : elements
  const group = common(scopedElements.map((el) => groupIdOf(org, el)))
  const created = common(scopedElements.map((el) => phaseCreatedOf(org, el)))
  const demolished = common(elements.map((el) => phaseDemolishedOf(org, el) ?? NOT_DEMOLISHED))
  const anyDemolished = elements.some((el) => phaseDemolishedOf(org, el) !== null)
  const locked = elements.map((el) => org.groupById.get(groupIdOf(org, el))).find((g) => g?.entry.locked)
  const blocked = !canEdit ? blockedReason : locked ? `"${locked.entry.name}" is locked. Unlock it in Manage › Groups & phases to change ${bulk ? 'demolition for the whole selection' : what}.` : null
  const activePhase = org.phases.find((p) => p.id === org.activePhaseId)
  const run = (refusal: string | null) => setError(refusal)
  const selection = JSON.stringify([distinct, scopedIds])
  const isStale = (saved: PendingReview<unknown> | null) => saved !== null &&
    (saved.model.elements !== model.elements || saved.model.revision !== model.revision || saved.model.modelId !== model.modelId || saved.selection !== selection)
  const stale = isStale(pending)
  const phaseStale = isStale(pendingPhase)
  const review = pending?.review
  const phaseReview = pendingPhase?.review
  const apply = () => {
    if (!canEdit || stale || scopeUnavailable || !review?.ok || !review.command) return
    const refusal = submit(review.command, `Move ${review.command.ids.length} to ${review.groupName}`)
    setError(refusal)
    if (refusal) return
    setPending(null)
    setNotice(`Group change submitted for ${review.command.ids.length} of ${review.total}. ${review.total - review.command.ids.length} skipped.`)
  }
  const applyPhase = () => {
    if (!canEdit || phaseStale || scopeUnavailable || !phaseReview?.ok || !phaseReview.command) return
    const refusal = submit(phaseReview.command, `Set Built in for ${phaseReview.command.ids.length} to ${phaseReview.phaseName}`)
    setError(refusal)
    if (refusal) return
    setPendingPhase(null)
    setPhaseNotice(`Built in change submitted for ${phaseReview.command.ids.length} of ${phaseReview.total}. ${phaseReview.total - phaseReview.command.ids.length} skipped.`)
  }

  return (
    <FieldSet data-testid="element-organization">
      <FieldLegend variant="label">Group and phase</FieldLegend>
      <FieldGroup className="gap-3">
        {bulk && (scopes.length > 0 || scopeUnavailable) && (
          <Field>
            <FieldLabel htmlFor="group-change-scope">Scope of Group and Built in changes</FieldLabel>
            <NativeSelect id="group-change-scope" value={scopeKey} disabled={!canEdit} onChange={(event) => {
              setScopeKey(event.currentTarget.value)
              setPending(null)
              setPendingPhase(null)
              setError(null)
              setNotice(null)
              setPhaseNotice(null)
            }}>
              <option value="">All selected ({distinct.length})</option>
              {scopeUnavailable && <option value={scopeKey} disabled>This scope is no longer available</option>}
              {scopes.map((item) => <option key={item.key} value={item.key}>{item.label} · {item.ids.length}</option>)}
            </NativeSelect>
            <FieldDescription>{scopeUnavailable ? 'Choose a new scope to continue.' : 'Only Group and Built in use this scope. Your selection and demolition controls stay as they are.'}</FieldDescription>
          </Field>
        )}
        <Field>
          <FieldLabel htmlFor="el-group">Group</FieldLabel>
          <Select
            value={pending?.value ?? group}
            disabled={bulk ? !canEdit || scopeUnavailable : blocked !== null}
            onValueChange={(id) => {
              if (id === MIXED || !canEdit || scopeUnavailable) return
              setNotice(null)
              setPhaseNotice(null)
              setPendingPhase(null)
              if (!bulk) {
                run(submit({ type: 'assign_elements_to_group', ids: list, groupId: id }, `move ${what} to ${org.groupById.get(id)?.entry.name ?? 'that group'}`))
                return
              }
              setError(null)
              setPending({ value: id, model, selection, review: previewGroupAssignment(model, scopedIds, id) })
            }}
          >
            <SelectTrigger id="el-group" size="sm" data-testid="element-group">
              <SelectValue placeholder="Mixed groups" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {group === MIXED && (
                  <SelectItem value={MIXED} disabled>
                    Mixed groups
                  </SelectItem>
                )}
                {org.groups.map((g) => (
                  <SelectItem key={g.id} value={g.id} disabled={g.entry.locked}>
                    {g.entry.name}
                    {g.entry.locked ? ' (locked)' : ''}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {bulk && (
            <FieldDescription data-testid="element-group-current">
              {group === MIXED ? 'Mixed groups in the current selection.' : `Current group: ${org.groupById.get(group)?.entry.name ?? group}.`}
              {!pending ? ' Choose a different group to review the change.' : ''}
            </FieldDescription>
          )}
          {pending && (
            <div className="space-y-2" data-testid="element-group-review">
              <FieldDescription role="status">
                {stale ? 'The model or selection changed. Cancel and choose the group again.' : review?.ok ? scopeWords(review) : review?.message}
              </FieldDescription>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" type="button" disabled={!canEdit || stale || scopeUnavailable || !review?.ok || !review.command} onClick={apply}>Apply group change</Button>
                <Button size="sm" type="button" variant="outline" onClick={() => { setPending(null); setError(null) }}>Cancel</Button>
              </div>
            </div>
          )}
          {notice && <FieldDescription role="status" data-testid="element-group-result">{notice}</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="el-phase-created">Built in</FieldLabel>
          <Select
            value={pendingPhase?.value ?? created}
            disabled={bulk ? !canEdit || scopeUnavailable : blocked !== null}
            onValueChange={(id) => {
              if (id === MIXED || !canEdit || scopeUnavailable) return
              setPending(null)
              setNotice(null)
              setPhaseNotice(null)
              if (!bulk) {
                run(submit({ type: 'set_element_phases', ids: list, phaseCreated: id }, `set ${what} as built in ${org.phases.find((p) => p.id === id)?.entry.name ?? 'that phase'}`))
                return
              }
              setError(null)
              setPendingPhase({ value: id, model, selection, review: previewCreationPhase(model, scopedIds, id) })
            }}
          >
            <SelectTrigger id="el-phase-created" size="sm" data-testid="element-phase-created">
              <SelectValue placeholder="Mixed phases" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {created === MIXED && (
                  <SelectItem value={MIXED} disabled>
                    Mixed phases
                  </SelectItem>
                )}
                {org.phases.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.entry.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
          {bulk && (
            <FieldDescription data-testid="element-phase-created-current">
              {created === MIXED ? 'Mixed Built in values in the current selection.' : `Current Built in: ${org.phases.find((p) => p.id === created)?.entry.name ?? created}.`}
              {!pendingPhase ? ' Choose a different phase to review the change.' : ''}
            </FieldDescription>
          )}
          {pendingPhase && (
            <div className="space-y-2" data-testid="element-phase-created-review">
              <FieldDescription role="status">
                {phaseStale ? 'The model or selection changed. Cancel and choose the phase again.' : phaseReview?.ok ? creationPhaseWords(phaseReview) : phaseReview?.message}
              </FieldDescription>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" type="button" disabled={!canEdit || phaseStale || scopeUnavailable || !phaseReview?.ok || !phaseReview.command} onClick={applyPhase}>Apply Built in change</Button>
                <Button size="sm" type="button" variant="outline" onClick={() => { setPendingPhase(null); setError(null) }}>Cancel</Button>
              </div>
            </div>
          )}
          {phaseNotice && <FieldDescription role="status" data-testid="element-phase-created-result">{phaseNotice}</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor="el-phase-demolished">Demolished in</FieldLabel>
          <Select
            value={demolished}
            disabled={blocked !== null}
            onValueChange={(id) => id !== MIXED && run(submit({ type: 'set_element_phases', ids: list, phaseDemolished: id === NOT_DEMOLISHED ? null : id }, id === NOT_DEMOLISHED ? `restore ${what}` : `demolish ${what}`))}
          >
            <SelectTrigger id="el-phase-demolished" size="sm" data-testid="element-phase-demolished">
              <SelectValue placeholder="Mixed" />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                {demolished === MIXED && (
                  <SelectItem value={MIXED} disabled>
                    Mixed
                  </SelectItem>
                )}
                <SelectItem value={NOT_DEMOLISHED}>Not demolished</SelectItem>
                {org.phases.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.entry.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            </SelectContent>
          </Select>
        </Field>
        {anyDemolished ? (
          <Button variant="outline" size="sm" disabled={blocked !== null} onClick={() => run(submit({ type: 'undemolish_elements', ids: list }, `restore ${what}`))} data-testid="element-undemolish">
            <Undo2 data-icon="inline-start" />
            Not demolished
          </Button>
        ) : (
          <Button variant="outline" size="sm" disabled={blocked !== null} onClick={() => run(submit({ type: 'demolish_elements', ids: list }, `demolish ${what}`))} data-testid="element-demolish">
            <Hammer data-icon="inline-start" />
            Demolish in {activePhase?.entry.name ?? 'the active phase'}
          </Button>
        )}
        {(error ?? blocked) && <FieldDescription className={error ? 'text-danger-600' : undefined}>{error ?? blocked}</FieldDescription>}
      </FieldGroup>
    </FieldSet>
  )
}
