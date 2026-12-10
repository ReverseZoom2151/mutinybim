import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type ModelState, type Wall } from '@permitzip/bim-kernel'
import { ModelSession } from '../src/editor/model-session'
import { nextPlanPick, staysAtPick } from '../src/editor/live-plan-pick'
import { getSelectionLocks, setSelectionLocks } from '../src/editor/selection-locks'
import type { Pick, PickEligibility } from '@permitzip/bim-viewer-3d'
import { Vector3 } from 'three'

import { snapPoint } from '../src/editor/architecture/tools/snap'

it('cycles distinct overlaps forward or backward and wraps', () => {
  const peers = ['near', 'middle', 'far']
  expect(nextPlanPick(peers, 'near', 1)).toEqual({ id: 'middle', index: 1 })
  expect(nextPlanPick(peers, 'near', -1)).toEqual({ id: 'far', index: 2 })
  expect(nextPlanPick(peers, 'far', 1)).toEqual({ id: 'near', index: 0 })
  expect(nextPlanPick(peers, 'hidden', 1)).toEqual({ id: 'near', index: 0 })
  expect(nextPlanPick(['one'], 'one', 1)).toBeNull()
})

it('carries an explicit focus through small pointer jitter only', () => {
  expect(staysAtPick({ x: 30, y: 30 }, { x: 31, y: 31 })).toBe(true)
  expect(staysAtPick({ x: 30, y: 30 }, { x: 33, y: 31 })).toBe(false)
})

const wall = (id: string): Wall => ({
  id: asElementId(id), version: 1, authoredRev: {}, kind: 'wall',
  partition: { level: 'Level 1', zone: 'A', discipline: 'architecture' },
  start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 100, height: 3000, wallType: 'Partition',
})
const modelWith = (...walls: Wall[]): ModelState => {
  const level: BimElement = { id: asElementId('L1'), version: 1, authoredRev: {}, kind: 'level', elevationMm: 0, name: 'Level 1' }
  return {
    modelId: 'live-plan-pick-test', settings: DEFAULT_SETTINGS, revision: asRevision(0), connections: [],
    elements: Object.fromEntries([...walls, level].map((el) => [el.id, el])),
  }
}

it('uses the exact previewed overlap on click and cannot select a now-hidden candidate', async () => {
  const near = wall('near')
  const far = wall('far')
  const model = modelWith(near, far)
  const onSelection = jest.fn()
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'editor', name: 'Editor' }, { onSelection } as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const nearHit = { elementId: near.id, source: 'native', distance: 1, point: {} }
  const farHit = { elementId: far.id, source: 'native', distance: 2, point: {} }
  const pickPlanOverlaps = jest.fn(() => [nearHit, farHit])
  const selectElement = jest.fn(async () => {})
  const viewer = {
    getMode: () => 'plan',
    pickNativeInFront: () => nearHit,
    pickPlanOverlaps,
    selectElement,
    setGroupSelection: jest.fn(), setHighlight: jest.fn(),
  }
  const internal = session as unknown as { kernel: unknown; view: ModelState; viewer: typeof viewer; canEdit: () => boolean }
  internal.view = model
  internal.kernel = { selectionScopes: (_: ModelState, id: string) => [{ kind: 'element', ids: [id] }] }
  internal.viewer = viewer
  internal.canEdit = () => false
  expect(session.hoverAt(100, 100)).toMatch(/overlapping/)
  expect(pickPlanOverlaps).not.toHaveBeenCalled()
  expect(session.tabCycle(1)).toMatch(/2 of 2.*far/)
  expect(await session.selectAt(100, 100)).toBe(farHit)
  expect(onSelection).toHaveBeenLastCalledWith({ kind: 'authored', element: far })
  expect(selectElement).toHaveBeenLastCalledWith(far.id)

  session.hoverAt(100, 100)
  expect(session.tabCycle(1)).toMatch(/2 of 2.*far/)
  pickPlanOverlaps.mockReturnValueOnce([nearHit])
  expect(await session.selectAt(100, 100)).toBeNull()
  expect(selectElement).toHaveBeenCalledTimes(1)
})

it('passes the current pinned and linked selection controls before ranking and keeps linked provenance out of authored selection', async () => {
  const pinned: Wall = { ...wall('near-locked'), locked: { state: 'existing', reason: 'Synthetic lock' } }
  const own = wall('other-wall')
  const model = modelWith(pinned, own)
  const onSelection = jest.fn()
  const session = new ModelSession(document.createElement('div'), { kind: 'human', id: 'editor', name: 'Editor' }, { onSelection } as unknown as ConstructorParameters<typeof ModelSession>[2], async () => null)
  const linked: Pick = { source: 'reference', referenceId: 'native-name-must-not-be-used', localId: 7, point: new Vector3() }
  const asPick = (w: Wall): Pick => ({ source: 'native', elementId: w.id, point: new Vector3() })
  const viewer = {
    pick: jest.fn(async (_x: number, _y: number, selection?: PickEligibility) => {
      if (!selection?.acceptNative || selection.acceptNative(pinned.id)) return asPick(pinned)
      if (selection.includeReferences !== false) return linked
      return selection.acceptNative(own.id) ? asPick(own) : null
    }),
    select: jest.fn(async () => {}), referenceProperties: jest.fn(async () => null), setGroupSelection: jest.fn(),
  }
  const internal = session as unknown as { view: ModelState; viewer: typeof viewer; selectedId: string | null }
  internal.view = model
  internal.viewer = viewer
  const before = getSelectionLocks()
  try {
    setSelectionLocks({ locked: false, links: true })
    expect(await session.selectAt(100, 100)).toEqual(linked)
    expect(internal.selectedId).toBeNull()
    expect(onSelection).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'reference' }))
    setSelectionLocks({ links: false })
    expect(await session.selectAt(100, 100)).toEqual(asPick(own))
    expect(onSelection).toHaveBeenLastCalledWith({ kind: 'authored', element: own })
    setSelectionLocks({ locked: true })
    expect(await session.selectAt(100, 100)).toEqual(asPick(pinned))
    expect(onSelection).toHaveBeenLastCalledWith({ kind: 'authored', element: pinned })
    expect(model.elements[pinned.id]).toMatchObject({ locked: { state: 'existing' } })
    setSelectionLocks({ links: true })
    viewer.pick.mockImplementationOnce(async () => { setSelectionLocks({ links: false }); return linked })
    expect(await session.selectAt(100, 100)).toBeNull()
    expect(viewer.select).toHaveBeenLastCalledWith(null)
  } finally { setSelectionLocks(before) }
})

it('reports the actual snap winner without changing the existing endpoint and grid priority', () => {
  const model = modelWith(wall('wall'))
  const base = { model, levelId: 'L1', corners: [], toleranceMm: 80, gridMm: 152.4 }
  expect(snapPoint({ ...base, raw: { x: 50, y: 30 } })).toMatchObject({ kind: 'end', targetId: 'wall', label: 'Wall endpoint', point: { x: 0, y: 0 } })
  expect(snapPoint({ ...base, raw: { x: 1100, y: 30 } })).toMatchObject({ kind: 'along', targetId: 'wall', label: 'Wall centreline', point: { x: 1100, y: 0 } })
  expect(snapPoint({ ...base, raw: { x: 620, y: 700 } })).toMatchObject({ kind: 'grid', label: expect.stringMatching(/drafting grid/), point: { x: 610, y: 762 } })
})
