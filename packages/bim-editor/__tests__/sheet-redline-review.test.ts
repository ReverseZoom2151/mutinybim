import { act, renderHook, waitFor } from '@testing-library/react'
import { asElementId, asRevision, buildSheetSceneFor, carryRevision, commandSchema, DEFAULT_SETTINGS, draftElements, executeCommand, freezeElements, lineJoinsOf, withUpgradePolicy, type DrawingItem, type ModelState } from '@permitzip/bim-kernel'
import type { BranchChannel } from '../src/editor/branches/useBranches'
import { appliedRevision, fadeAppliedMarkups, NO_REVIEW_LINES, outlinePath, projectRedlineChange, type RedlineHistory } from '../src/editor/views-sheets/redline-review'
import { useRedlineReview } from '../src/editor/views-sheets/use-redline-review'

function run(model: ModelState, raw: Record<string, unknown>, revision = model.revision + 1): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(raw)))
  if (!res.ok) throw new Error(`Command ${String(raw.type)} failed: ${res.error.message}`)
  return { ...res.model, revision: asRevision(revision) }
}

function fixture(joined = false) {
  let model: ModelState = { modelId: 'redline-demo', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  model = run(model, { type: 'create_level', levelId: 'l1', name: 'Ground', elevationMm: 0 })
  model = run(model, {
    type: 'add_architecture', levelId: 'l1', walls: [
      { wallId: 'reviewed', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200, heightMm: 3000 },
      { wallId: 'unrelated', start: { x: 0, y: 7000 }, end: { x: 4000, y: 7000 }, thicknessMm: 200, heightMm: 3000 },
      ...(joined ? [{ wallId: 'neighbor', start: { x: 4000, y: 0 }, end: { x: 4000, y: 3000 }, thicknessMm: 200, heightMm: 3000 }] : []),
    ],
  })
  model = run(model, { type: 'create_view', viewId: 'v1', name: 'Ground', viewType: 'floor_plan', crop: { min: { x: -1000, y: -1000 }, max: { x: 5000, y: 10000 } }, props: { level: 'Ground', scale: 100 } })
  model = run(model, { type: 'create_sheet', sheetId: 'sh1', number: 'A-101', name: 'Ground' })
  model = run(model, { type: 'place_viewport', viewportId: 'vp1', sheetId: 'sh1', viewId: 'v1', center: { x: 200, y: 200 } })
  model = run(model, { type: 'add_sheet_markup', itemId: 'review', sheetId: 'sh1', points: [{ x: 186, y: 251 }, { x: 211, y: 244 }] })
  model = run(model, { type: 'add_sheet_markup', itemId: 'manual', sheetId: 'sh1', points: [{ x: 192, y: 115 }, { x: 172, y: 133 }] })
  model = run(model, { type: 'update_sheet_markup', itemId: 'manual', status: 'addressed' })
  const before = model
  model = run(model, { type: 'move_elements', ids: ['reviewed', 'unrelated'], delta: { x: 0, y: 1500 } })
  const at = model.revision
  const accepted = model
  model = run(model, {
    type: 'update_sheet_markup', itemId: 'review', status: 'addressed', revisionStatus: 'accepted',
    revision: { summary: 'Move the wall north', targetElementIds: ['reviewed'], appliedAtRevision: at },
  })
  const changed = ['reviewed', 'unrelated', 'review', ...(joined ? ['neighbor'] : [])]
  return { model, before, accepted, at, changed, item: model.elements.review as DrawingItem }
}

function proof(f: ReturnType<typeof fixture>): RedlineHistory {
  return {
    at: f.at, verifiedThrough: f.model.revision, changed: f.changed,
    before: Object.fromEntries(f.changed.map((id) => [id, f.before.elements[id] ?? null])),
    after: Object.fromEntries(f.changed.map((id) => [id, f.accepted.elements[id] ?? null])),
  }
}

it('separates the actual old and new projected outlines, without the other wall edited in the same revision', () => {
  const f = fixture()
  const history = proof(f)
  const result = projectRedlineChange(f.model, 'sh1', ['reviewed'], history)
  expect(result.before).toHaveLength(4)
  expect(result.after).toHaveLength(4)
  expect(result.before.map(outlinePath)).not.toEqual(result.after.map(outlinePath))
  const other = projectRedlineChange(f.model, 'sh1', ['unrelated'], history)
  expect(other.before).toHaveLength(4)
  const unrelated = new Set([...other.before, ...other.after].map(outlinePath))
  expect([...result.before, ...result.after].some((p) => unrelated.has(outlinePath(p)))).toBe(false)
})

it('does not imply a stale target is still there, or draw an unverified ghost', () => {
  const f = fixture()
  const history = proof(f)
  const later = run(f.model, { type: 'move_elements', ids: ['reviewed'], delta: { x: 0, y: 2000 } })
  expect(projectRedlineChange(later, 'sh1', ['reviewed'], history)).toBe(NO_REVIEW_LINES)
  expect(projectRedlineChange(later, 'sh1', ['reviewed'], { ...history, verifiedThrough: later.revision })).toBe(NO_REVIEW_LINES)
  expect(projectRedlineChange(f.model, 'sh1', ['reviewed'], { ...history, before: {} })).toBe(NO_REVIEW_LINES)
  expect(projectRedlineChange(f.model, 'sh1', ['reviewed'], { ...history, before: history.after })).toBe(NO_REVIEW_LINES)
})

it('does not ghost the fictional end cap on a corner whose unlisted neighbour carried with the move', () => {
  const f = fixture(true)
  const history = proof(f)
  expect(lineJoinsOf(f.before.elements, 'reviewed')?.cleanups[1].style).toBe('miter')
  expect(lineJoinsOf(f.accepted.elements, 'reviewed')?.cleanups[1].style).toBe('miter')
  expect(f.accepted.elements.neighbor).not.toEqual(f.before.elements.neighbor)
  const originalTargetOnly = projectRedlineChange(f.model, 'sh1', ['reviewed'], { ...history, changed: ['reviewed'] })
  expect(originalTargetOnly.before).not.toHaveLength(0)
  expect(projectRedlineChange(f.model, 'sh1', ['reviewed'], history)).toBe(NO_REVIEW_LINES)
  expect(projectRedlineChange(f.model, 'sh1', ['reviewed', 'neighbor'], history).before.length).toBeGreaterThan(0)
})

it('suppresses an earlier outline when the viewport has since moved', () => {
  const f = fixture()
  const history = proof(f)
  const later = run(f.model, { type: 'move_viewport', viewportId: 'vp1', center: { x: 210, y: 205 } })
  expect(projectRedlineChange(later, 'sh1', ['reviewed'], {
    ...history, before: { ...history.before, vp1: f.before.elements.vp1! },
    changed: [...history.changed, 'vp1'], verifiedThrough: later.revision,
  })).toBe(NO_REVIEW_LINES)
})

it('carries the join index into historical variants without scanning 50,000 walls on unrelated revisions', () => {
  const f = fixture()
  const history = proof(f)
  const otherLevel = run(f.model, { type: 'create_level', levelId: 'l2', name: 'Other level', elevationMm: 9000 })
  const warm = draftElements(otherLevel.elements)
  const wall = otherLevel.elements.reviewed
  if (wall?.kind !== 'wall' || !wall.partition) throw new Error('test wall needs a level partition')
  const count = 50_000
  let reads = 0
  for (let i = 0; i < count; i++) {
    const x = 20_000 + i * 5000
    const id = asElementId(`outside-${i}`)
    warm[id] = {
      ...wall, id, partition: { ...wall.partition, level: 'Other level' },
      end: { x: x + 1200, y: 0 },
      get start() { reads++; return { x, y: 0 } },
    }
  }
  let model = { ...otherLevel, elements: freezeElements(warm) }
  lineJoinsOf(model.elements, 'reviewed')
  expect(reads).toBe(count)
  reads = 0
  for (let i = 0; i < 3; i++) {
    const next = run(model, { type: 'update_sheet_markup', itemId: 'manual', note: `Backcheck ${i}` })
    carryRevision(model.elements, next.elements, ['manual'])
    model = next
    const revisionProof = {
      ...history, before: { ...history.before, manual: f.before.elements.manual ?? null },
      changed: [...history.changed, 'manual'], verifiedThrough: model.revision,
    }
    reads = 0
    expect(projectRedlineChange(model, 'sh1', ['reviewed'], revisionProof).before).toHaveLength(4)
    expect(reads).toBe(0)
  }
})

it('reduces accepted ink and its yellow outline to half opacity on screen only', () => {
  const { model, item, at } = fixture()
  const manual = model.elements.manual as DrawingItem
  const scene = buildSheetSceneFor(model, 'sh1', { projectName: 'Redline Test', includeMarkups: true })
  const faded = fadeAppliedMarkups(scene, [item, manual])
  const opacity = (s: typeof scene, id: string) => s.primitives.flatMap((p) => p.kind === 'stroke' && p.markupId === id ? [p.opacity] : [])
  expect(opacity(faded, 'review')).toEqual([0.24, 0.46])
  expect(opacity(scene, 'review')).toEqual([0.48, 0.92])
  expect(opacity(faded, 'manual')).toEqual([0.48, 0.92])
  expect(appliedRevision(manual, model.revision)).toBeUndefined()
  expect(appliedRevision(item, at - 1)).toBeUndefined()
  expect(buildSheetSceneFor(model, 'sh1', { projectName: 'Redline Test' }).primitives.some((p) => p.kind === 'stroke')).toBe(false)
})

it('queries bounded history for the selected redline and drops the overlay on deselection', async () => {
  const { model, item, before, accepted, at, changed } = fixture()
  const request = jest.fn(async (msg: Parameters<BranchChannel['request']>[0]): ReturnType<BranchChannel['request']> => {
    if (msg.type === 'changed_between') return { type: 'changed_between_result', requestId: 'review', ids: changed, truncated: false }
    if (msg.type !== 'state_at') throw new Error('expected state_at')
    const source = msg.revision === at ? accepted : before
    return { type: 'state_at_result', requestId: 'review', revision: source.revision, elements: Object.fromEntries(msg.ids.map((id) => [id, source.elements[id] ?? null])) }
  })
  const channel: BranchChannel = { request, branch: () => null, branchesAvailable: () => true }
  const initialProps: { selected: DrawingItem | null } = { selected: null }
  const { result, rerender } = renderHook(({ selected }) => useRedlineReview(model, 'sh1', selected, channel), { initialProps })
  expect(result.current).toEqual(NO_REVIEW_LINES)
  expect(request).not.toHaveBeenCalled()
  rerender({ selected: item })
  await waitFor(() => expect(result.current.before).toHaveLength(4))
  expect(request.mock.calls.map(([msg]) => msg)).toEqual([
    { type: 'changed_between', from: at - 1, to: model.revision },
    { type: 'state_at', revision: at - 1, ids: changed },
    { type: 'state_at', revision: at, ids: ['reviewed'] },
  ])
  rerender({ selected: null })
  expect(result.current).toEqual(NO_REVIEW_LINES)
})

it.each(['missing', 'oversized', 'truncated'])('omits the overlay for %s history', async (problem) => {
  const { model, item } = fixture()
  const request = jest.fn(async (): ReturnType<BranchChannel['request']> => {
    if (problem === 'missing') return { type: 'request_refused', requestId: 'review', reason: 'Version history is not available.' }
    return {
      type: 'changed_between_result', requestId: 'review',
      ids: Array.from({ length: problem === 'oversized' ? 256 : 1 }, (_, i) => `other-${i}`), truncated: problem === 'truncated',
    } as Awaited<ReturnType<BranchChannel['request']>>
  })
  const channel: BranchChannel = { request, branch: () => null, branchesAvailable: () => true }
  const { result } = renderHook(() => useRedlineReview(model, 'sh1', item, channel))
  await act(async () => { await request.mock.results[0]?.value })
  expect(request).toHaveBeenCalledTimes(1)
  expect(result.current).toBe(NO_REVIEW_LINES)
})
