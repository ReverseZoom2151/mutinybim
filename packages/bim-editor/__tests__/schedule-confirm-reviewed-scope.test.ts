/** @jest-environment node */
import { createShowcaseDemoModel } from '@permitzip/bim-first-party/seed'
import { asRevision, partDefinition, type Actor, type Command, type ModelState, type ScheduleDefinitionV2 } from '@permitzip/bim-kernel'
import { modelFileText, parseModelFile } from '../../bim-cli/src/model-file'
import { InMemoryCommitStore, LocalScheduleClient, LocalScheduleRunner, Sequencer, SyncScheduleConnection, kernelScheduleEvaluator, type ScheduleEvent } from '@permitzip/bim-sync'
import { commit, levelRecord, modelOf } from '../../bim-kernel/__tests__/q7-fixtures'
import { KernelCellPlanner } from '../src/editor/schedules/schedule-planner'

const viewId = 'view-sched-g440-zone-markers'
const actor: Actor = { id: 'grouped-editor', name: 'Grouped Editor', kind: 'human' }
const ids = ['zm-1', 'zm-2', 'zm-3'] as const
const values = (model: ModelState) => ids.map((id) => {
  const part = model.elements[id]
  return part?.kind === 'part' ? part.values.zone_note : null
})
const lockSwap: Command = { type: 'batch_edits', label: 'Swap lock', commands: [
  { type: 'set_element_locks', ids: ['zm-2'], locked: false },
  { type: 'set_element_locks', ids: ['zm-3'], locked: true },
] }

it('refuses stale G-440 confirmation without editing, saves the fresh scope, and undoes only that edit', async () => {
  let model = createShowcaseDemoModel()
  let saved = modelFileText(model)
  const sequencer = await Sequencer.start(new InMemoryCommitStore(model, [], (head) => { saved = modelFileText(head) }))
  sequencer.setUpgradePolicy(() => true)
  let client: LocalScheduleClient
  const runner = new LocalScheduleRunner(kernelScheduleEvaluator(), model, (msg) => client.receive(msg))
  let raceWithNewRevision = false
  let seq = 0
  const request = (command: Command) => ({ idempotencyKey: 'schedule-review-' + ++seq, baseRevision: model.revision, actor, command })
  const submit = async (edit: ReturnType<typeof request>) => {
    const before = model.revision
    const outcome = await sequencer.submit(edit)
    if (outcome.status === 'committed') {
      model = await sequencer.head()
      for (const change of await sequencer.changesSince(before)) runner.commit(change, model)
    }
    return outcome
  }
  const advance = async (command: Command) => {
    const outcome = await submit(request(command))
    if (outcome.status !== 'committed') throw new Error(outcome.error.message)
  }
  client = new LocalScheduleClient((msg) => void runner.handle(msg), (command) => {
    const edit = request(command)
    const outcome = (async () => {
      if (raceWithNewRevision) await advance(lockSwap)
      return submit(edit)
    })()
    return { ok: true, request: edit, outcome }
  })
  const grid = new SyncScheduleConnection(client, { id: actor.id, name: actor.name, color: 'blue' }, { planner: new KernelCellPlanner({ model: () => model }) })
  try {
    let capture!: (event: Extract<ScheduleEvent, { type: 'rows' }>) => void
    const opened = new Promise<Extract<ScheduleEvent, { type: 'rows' }>>((resolve) => { capture = resolve })
    const sub = grid.open({ viewId }, (event) => { if (event.type === 'rows') capture(event) })
    const initial = await opened
    const rowKey = initial.rows.rowKeys[0]!
    const batch = { source: 'type', edits: [{ rowKey, columnId: 'zone_note', value: 'West' }] } as const
    const original = await sub.preview(batch)
    expect(original.groupedRows).toEqual([expect.objectContaining({ itemCount: 2, message: expect.stringContaining('1 is locked') })])
    expect(original.reviewToken).toBeDefined()
    expect(await sub.edit(batch)).toMatchObject({ ok: false })
    expect(values(model)).toEqual(['North', 'South', 'East'])

    // Deliver a new head after the client plans, but before the saved commit.
    raceWithNewRevision = true
    expect(await sub.edit({ ...batch, reviewToken: original.reviewToken! })).toMatchObject({ ok: false, message: expect.stringContaining('Preview it again.') })
    raceWithNewRevision = false
    const changedHead = model
    const sentBeforeRetry = seq
    expect(await sub.edit({ ...batch, reviewToken: original.reviewToken! })).toMatchObject({ ok: false, message: expect.stringContaining('reviewed scope changed') })
    expect(seq).toBe(sentBeforeRetry)
    expect((await sequencer.head()).revision).toBe(changedHead.revision)
    expect(values(changedHead)).toEqual(['North', 'South', 'East'])

    const fresh = await sub.preview(batch)
    expect(fresh.groupedRows).toEqual(original.groupedRows)
    expect(fresh.reviewToken).toBeDefined()
    expect(fresh.reviewToken).not.toBe(original.reviewToken)
    const result = await sub.edit({ ...batch, reviewToken: fresh.reviewToken! })
    expect(result).toMatchObject({ ok: true })
    expect(values(parseModelFile(saved, 'g440.model.json'))).toEqual(['West', 'West', 'East'])
    if (!result.ok) throw new Error('No edit revision to undo')
    await advance({ type: 'undo', revision: asRevision(result.revision) })
    expect(values(parseModelFile(saved, 'g440.model.json'))).toEqual(['North', 'South', 'East'])
    const undoReview = await sub.preview(batch)
    expect(undoReview.groupedRows).toEqual(fresh.groupedRows)
  } finally {
    grid.dispose()
  }
}, 60_000)



it('pins recipient IDs for type edits even when the row, command, revision and displayed count stay the same', () => {
  const viewId = 'type-review-schedule'
  const typeId = 'reviewed-marker'
  const partType = partDefinition('Synthetic marker', {
    typeName: 'Type-reviewed marker', category: 'generic',
    typeParams: [{ name: 'zone_note', label: 'Zone note', kind: 'text', default: 'North' }],
    typeValues: { zone_note: 'North' },
    instanceParams: [], connectors: [],
    geometry: [{ kind: 'box', center: [0, 0, 100], size: [600, 600, 200] }],
    symbol: [{ kind: 'rect', center: [0, 0], size: [600, 600] }],
    tagFields: ['mark'], source: { kind: 'builtin', libraryVersion: '1.0.0' },
  })
  const definition: ScheduleDefinitionV2 = {
    name: 'Type review', source: { kind: 'classes', classes: ['gen.generic_model'], includeSubclasses: true },
    columns: [{ id: 'zone_note', kind: 'parameter', path: 'zone_note' }],
    filters: [{ path: 'mark', op: 'equals', value: 'SHOWN' }], sort: [], groups: [], grandTotals: false,
    itemize: true, presentation: { kind: 'list' }, display: { textSizeMm: 2.5, emptyText: '' },
  }
  const placed = commit(modelOf([levelRecord()], 'schedule-type-scope'), {
    type: 'place_part', partId: 'representative', typeId, partType,
    levelId: 'lvl-1', position: { x: 0, y: 0 }, mark: 'SHOWN',
  })
  const before = commit(placed, { type: 'create_view', viewId, name: definition.name, viewType: 'schedule', props: { scheduleV2: definition } })
  const withHiddenSibling = (partId: string) => commit(before, {
    type: 'place_part', partId, typeId, levelId: 'lvl-1', position: { x: 1000, y: 0 }, mark: 'HIDDEN',
  })
  let model = withHiddenSibling('sibling-before')
  const opened = kernelScheduleEvaluator().open(model, { viewId })
  if (!opened.ok) throw new Error(opened.message)
  const rows = opened.instance.rows()
  expect(rows.rowKeys).toEqual(['representative'])
  const planner = new KernelCellPlanner({ model: () => model })
  const batch = { source: 'type', edits: [{ rowKey: 'representative', columnId: 'zone_note', value: 'West' }] } as const
  const reviewed = planner.plan(rows, batch)
  expect(reviewed.typeScope).toEqual([expect.objectContaining({ instanceCount: 2 })])
  expect(reviewed.reviewToken).toBeDefined()
  model = withHiddenSibling('sibling-after')
  const replanned = planner.plan(rows, batch)
  expect(replanned.typeScope).toEqual(reviewed.typeScope)
  expect(replanned.command).toEqual(reviewed.command)
  expect(replanned.reviewToken).not.toBe(reviewed.reviewToken)
})
