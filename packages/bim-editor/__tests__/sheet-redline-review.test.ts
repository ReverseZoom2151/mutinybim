import { renderHook, waitFor } from '@testing-library/react'
import { asRevision, buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type DrawingItem, type ModelState } from '@permitzip/bim-kernel'
import type { BranchChannel } from '../src/editor/branches/useBranches'
import { appliedRevision, fadeAppliedMarkups, NO_REVIEW_LINES, outlinePath, projectRedlineChange } from '../src/editor/views-sheets/redline-review'
import { useRedlineReview } from '../src/editor/views-sheets/use-redline-review'

function run(model: ModelState, raw: Record<string, unknown>, revision = model.revision + 1): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(raw)))
  if (!res.ok) throw new Error(`Command ${String(raw.type)} failed: ${res.error.message}`)
  return { ...res.model, revision: asRevision(revision) }
}

function fixture() {
  let model: ModelState = { modelId: 'redline-demo', revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }
  model = run(model, { type: 'create_level', levelId: 'l1', name: 'Ground', elevationMm: 0 })
  model = run(model, {
    type: 'add_architecture', levelId: 'l1', walls: [
      { wallId: 'reviewed', start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thicknessMm: 200, heightMm: 3000 },
      { wallId: 'unrelated', start: { x: 0, y: 7000 }, end: { x: 4000, y: 7000 }, thicknessMm: 200, heightMm: 3000 },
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
  return { model, before, accepted, at, item: model.elements.review as DrawingItem }
}

it('separates the actual old and new projected outlines, without the other wall edited in the same revision', () => {
  const { model, before, accepted } = fixture()
  const result = projectRedlineChange(model, 'sh1', ['reviewed'], { reviewed: before.elements.reviewed! }, { reviewed: accepted.elements.reviewed! })
  expect(result.before).toHaveLength(4)
  expect(result.after).toHaveLength(4)
  expect(result.before.map(outlinePath)).not.toEqual(result.after.map(outlinePath))
  const other = projectRedlineChange(model, 'sh1', ['unrelated'], { unrelated: before.elements.unrelated! }, { unrelated: accepted.elements.unrelated! })
  expect(other.before).toHaveLength(4)
  const unrelated = new Set([...other.before, ...other.after].map(outlinePath))
  expect([...result.before, ...result.after].some((p) => unrelated.has(outlinePath(p)))).toBe(false)
})

it('does not imply a stale target is still there, or draw an unverified ghost', () => {
  const { model, before, accepted } = fixture()
  const later = run(model, { type: 'move_elements', ids: ['reviewed'], delta: { x: 0, y: 2000 } })
  const old = { reviewed: before.elements.reviewed! }
  const applied = { reviewed: accepted.elements.reviewed! }
  expect(projectRedlineChange(later, 'sh1', ['reviewed'], old, applied)).toEqual(NO_REVIEW_LINES)
  expect(projectRedlineChange(model, 'sh1', ['reviewed'], {}, applied)).toEqual(NO_REVIEW_LINES)
  expect(projectRedlineChange(model, 'sh1', ['reviewed'], applied, applied)).toEqual(NO_REVIEW_LINES)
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

it('queries only the selected accepted target and drops the overlay on deselection', async () => {
  const { model, item, before, accepted, at } = fixture()
  const request = jest.fn(async (msg: Parameters<BranchChannel['request']>[0]): ReturnType<BranchChannel['request']> => {
    if (msg.type !== 'state_at') throw new Error('expected state_at')
    const source = msg.revision === at ? accepted : before
    return { type: 'state_at_result', requestId: 'review', revision: source.revision, elements: { reviewed: source.elements.reviewed! } }
  })
  const channel: BranchChannel = { request, branch: () => null, branchesAvailable: () => true }
  const initialProps: { selected: DrawingItem | null } = { selected: null }
  const { result, rerender } = renderHook(({ selected }) => useRedlineReview(model, 'sh1', selected, channel), { initialProps })
  expect(result.current).toEqual(NO_REVIEW_LINES)
  expect(request).not.toHaveBeenCalled()
  rerender({ selected: item })
  await waitFor(() => expect(result.current.before).toHaveLength(4))
  expect(request.mock.calls.map(([msg]) => msg)).toEqual([
    { type: 'state_at', revision: at - 1, ids: ['reviewed'] },
    { type: 'state_at', revision: at, ids: ['reviewed'] },
  ])
  rerender({ selected: null })
  expect(result.current).toEqual(NO_REVIEW_LINES)
})
