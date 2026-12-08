import { render, screen } from '@testing-library/react'
import { asElementId, asRevision, DEFAULT_SETTINGS, type BimElement, type ModelState, type ReferenceSnapCandidates, type Wall } from '@permitzip/bim-kernel'
import { DraftOverlay } from '../src/editor/architecture/DraftOverlay'
import { toolById } from '../src/editor/architecture/tools/catalog'
import { startDraft } from '../src/editor/architecture/tools/draft'
import { snapPoint } from '../src/editor/architecture/tools/snap'

// A wall of our own and a linked model's wall drawn on the same line: the
// usual case when an existing-building link is loaded under new work.
const wall: Wall = {
  id: asElementId('own'), version: 1, authoredRev: {}, kind: 'wall',
  partition: { level: 'Level 1', zone: 'A', discipline: 'architecture' },
  start: { x: 0, y: 0 }, end: { x: 4000, y: 0 }, thickness: 100, height: 3000, wallType: 'Partition',
}
const level: BimElement = { id: asElementId('L1'), version: 1, authoredRev: {}, kind: 'level', elevationMm: 0, name: 'Level 1' }
const model: ModelState = {
  modelId: 'snap-target-provenance', settings: DEFAULT_SETTINGS, revision: asRevision(0), connections: [],
  elements: { [wall.id]: wall, [level.id]: level },
}
const ref = { sourceId: 'link-existing', globalId: '3vB2YO$MX4xv5uCqZZG05x' }
const linked = (dx = 0): ReferenceSnapCandidates => ({
  points: [
    { at: { x: dx, y: 0 }, kind: 'end', ref, label: 'End of the linked wall' },
    { at: { x: 4000 + dx, y: 0 }, kind: 'end', ref, label: 'End of the linked wall' },
  ],
  lines: [{ start: { x: dx, y: 0 }, end: { x: 4000 + dx, y: 0 }, kind: 'centre', ref, label: "On the linked wall's centre line" }],
})
const base = { model, levelId: 'L1', corners: [], toleranceMm: 80, gridMm: 152.4 }

it('keeps our own wall end when a linked wall end sits on the same point', () => {
  const snap = snapPoint({ ...base, raw: { x: 40, y: 20 }, linked: linked() })
  expect(snap).toMatchObject({ kind: 'end', targetId: 'own', label: 'Wall endpoint', point: { x: 0, y: 0 } })
  expect(snap.linkedRef).toBeUndefined()
})

it('keeps our own wall line when a linked centre line lies on it', () => {
  const snap = snapPoint({ ...base, raw: { x: 1500, y: 30 }, linked: linked() })
  expect(snap).toMatchObject({ kind: 'along', targetId: 'own', label: 'Wall centreline', point: { x: 1500, y: 0 } })
  expect(snap.linkedRef).toBeUndefined()
})

it('names the linked element it snapped to, read-only, when no wall of ours is there', () => {
  const empty: ModelState = { ...model, elements: { [level.id]: level } }
  const end = snapPoint({ ...base, model: empty, raw: { x: 40, y: 20 }, linked: linked() })
  expect(end).toMatchObject({ kind: 'end', label: 'End of the linked wall', linkedRef: ref, point: { x: 0, y: 0 } })
  expect(end.targetId).toBeUndefined()
  const along = snapPoint({ ...base, model: empty, raw: { x: 1500, y: 30 }, linked: linked() })
  expect(along).toMatchObject({ kind: 'along', linkedRef: ref, point: { x: 1500, y: 0 } })
  expect(along.targetId).toBeUndefined()
})

it('marks which model the snapped point came from', () => {
  const empty: ModelState = { ...model, elements: { [level.id]: level } }
  const tool = toolById('wall')
  if (!tool) throw new Error('The wall tool is missing.')
  const draw = (m: ModelState) => {
    const snap = snapPoint({ ...base, model: m, raw: { x: 40, y: 20 }, linked: linked() })
    return render(<svg><DraftOverlay draft={startDraft(tool)} pointer={{ x: 40, y: 20 }} snap={snap} elements={m.elements} toScreen={(p) => p} /></svg>)
  }
  const ours = draw(model)
  expect(screen.getByTestId('architecture-snap-marker').getAttribute('data-target')).toBe('own')
  expect(screen.getByTestId('architecture-snap-marker').hasAttribute('data-linked')).toBe(false)
  ours.unmount()
  draw(empty)
  expect(screen.getByTestId('architecture-snap-marker').getAttribute('data-linked')).toBe(`linked:${ref.sourceId}:${ref.globalId}`)
  expect(screen.getByTestId('architecture-snap-marker').hasAttribute('data-target')).toBe(false)
})

it('still takes a linked end that is plainly nearer than ours', () => {
  // 60 mm apart is two different corners, not one point drawn twice.
  const snap = snapPoint({ ...base, raw: { x: 58, y: 10 }, linked: linked(60) })
  expect(snap).toMatchObject({ kind: 'end', linkedRef: ref, point: { x: 60, y: 0 } })
})
