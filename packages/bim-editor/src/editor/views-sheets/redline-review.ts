import { canonicalJson, draftElements, drawView, frameForViewport, freezeElements, sheetViewports, viewCropAndWindow, type BimElement, type DrawingItem, type ModelState, type Primitive, type SheetScene, type Vec2 } from '@permitzip/bim-kernel'

export function appliedRevision(item: DrawingItem | null, revision: number): number | undefined {
  const spec = item?.markup
  const at = spec?.revision?.appliedAtRevision
  return spec?.status === 'addressed' && spec.revisionStatus === 'accepted' && at !== undefined && at > 0 && at <= revision ? at : undefined
}

/** Only the live sheet fades accepted ink. Print/check-set and agent renders keep their own ink settings. */
export function fadeAppliedMarkups(scene: SheetScene, markups: readonly DrawingItem[]): SheetScene {
  const ids = new Set<string>(markups.filter((item) => appliedRevision(item, scene.revision) !== undefined).map((item) => item.id))
  if (ids.size === 0) return scene
  return {
    ...scene,
    primitives: scene.primitives.map((p) => p.kind === 'stroke' && p.markupId && ids.has(p.markupId)
      ? { ...p, opacity: (p.opacity ?? 1) * 0.5 }
      : p),
  }
}

type RecordsAt = Readonly<Record<string, BimElement | null>>
type Outline = Extract<Primitive, { kind: 'line' | 'circle' | 'rect' }>
export type RedlineLinework = { readonly before: readonly Outline[]; readonly after: readonly Outline[] }
export const NO_REVIEW_LINES: RedlineLinework = { before: [], after: [] }

const SUPPORTED_TARGETS = new Set(['wall', 'opening', 'space', 'slab', 'ceiling', 'beam', 'column', 'footing', 'part', 'run_segment', 'run_fitting'])
const SUPPORTED_VIEWS = new Set(['floor_plan', 'ceiling_plan', 'section', 'elevation'])

function liveRecord(record: BimElement | null | undefined): BimElement | null {
  return record && !('deleted' in record && record.deleted) ? record : null
}

function pointKey(p: Vec2): string {
  // Match the precision at which the sheet SVG draws linework.
  return `${p.x.toFixed(2)},${p.y.toFixed(2)}`
}

function outlines(prims: readonly Primitive[]): Map<string, Outline> {
  const map = new Map<string, Outline>()
  for (const p of prims) {
    if (p.noteId) continue
    if (p.kind === 'line') {
      const a = pointKey(p.a)
      const b = pointKey(p.b)
      if (a !== b) map.set(`l:${a < b ? `${a}:${b}` : `${b}:${a}`}`, p)
    } else if (p.kind === 'circle') map.set(`c:${pointKey(p.at)}:${p.r.toFixed(3)}`, p)
    else if (p.kind === 'rect') map.set(`r:${pointKey(p.at)}:${pointKey(p.size)}`, p)
  }
  return map
}

/**
 * Project an accepted change through the open sheet's existing drawing pipeline. Restore only the named
 * target rows, so an unrelated edit from the same commit is not presented as part of this redline. The
 * rest of the model and the viewport frames are the same in all three projections. If a target has
 * changed again or is missing from the loaded model, don't label a stale position as the current one.
 */
export function projectRedlineChange(model: ModelState, sheetId: string, ids: readonly string[], before: RecordsAt, after: RecordsAt): RedlineLinework {
  const sheet = model.elements[sheetId]
  if (sheet?.kind !== 'sheet' || sheet.deleted) return NO_REVIEW_LINES
  const draft = draftElements(model.elements)
  let changed = false
  for (const id of ids) {
    if (!Object.hasOwn(before, id) || !Object.hasOwn(after, id)) return NO_REVIEW_LINES
    const a = before[id]
    const b = after[id]
    if (!a && !b) continue
    const kind = a?.kind ?? b?.kind ?? ''
    if (!SUPPORTED_TARGETS.has(kind) || (a && a.id !== id) || (b && b.id !== id) || (a && b && a.kind !== b.kind)) continue
    const live = model.elements[id]
    if (canonicalJson(liveRecord(live)) !== canonicalJson(liveRecord(b))) return NO_REVIEW_LINES
    if (canonicalJson(a ?? null) === canonicalJson(b ?? null)) continue
    if (a) draft[id] = a
    else delete draft[id]
    changed = true
  }
  if (!changed) return NO_REVIEW_LINES
  const prior = { ...model, elements: freezeElements(draft) }
  const oldLines: Outline[] = []
  const currentLines: Outline[] = []
  for (const { viewport, view } of sheetViewports(model, sheet)) {
    if (!SUPPORTED_VIEWS.has(view.viewType)) continue
    // Auto-fit can reframe everything on a view. Don't present the crop's unrelated changes as an edit.
    if (canonicalJson(viewCropAndWindow(prior, view).crop) !== canonicalJson(viewCropAndWindow(model, view).crop)) continue
    const frame = frameForViewport(model, viewport, view)
    const beforePrimitives: Primitive[] = []
    const afterPrimitives: Primitive[] = []
    drawView(beforePrimitives, [], prior, view, frame)
    drawView(afterPrimitives, [], model, view, frame)
    const removed = outlines(beforePrimitives)
    const added = outlines(afterPrimitives)
    for (const [k, line] of removed) if (!added.has(k)) oldLines.push(line)
    for (const [k, line] of added) if (!removed.has(k)) currentLines.push(line)
  }
  return { before: oldLines, after: currentLines }
}

export function outlinePath(p: Outline): string {
  if (p.kind === 'line') return `M${p.a.x},${p.a.y}L${p.b.x},${p.b.y}`
  if (p.kind === 'rect') return `M${p.at.x},${p.at.y}h${p.size.x}v${p.size.y}h${-p.size.x}Z`
  return `M${p.at.x - p.r},${p.at.y}a${p.r},${p.r} 0 1 0 ${2 * p.r},0a${p.r},${p.r} 0 1 0 ${-2 * p.r},0`
}
