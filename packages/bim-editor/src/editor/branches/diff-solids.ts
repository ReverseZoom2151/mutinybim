import type { BimElement, ModelState } from '@permitzip/bim-kernel'
import { elementSolids, type Solid } from '@permitzip/bim-viewer-3d/light'

export interface DiffSolidsResult {
  readonly before: readonly Solid[]
  readonly after: readonly Solid[]
  readonly geometricCount: number
}

const MAX_DIFF_SOLIDS = 600

function isLive(el: BimElement | null | undefined): el is BimElement {
  return el !== undefined && el !== null && !('deleted' in el && (el as { deleted?: boolean }).deleted === true)
}

function solidsForElement(model: ModelState, id: string): readonly Solid[] {
  const el = model.elements[id]
  if (!isLive(el)) return []
  try {
    return elementSolids(el, undefined, model)
  } catch {
    return []
  }
}

export function buildDiffSolids(
  baseModel: ModelState,
  beforeOverrides: Readonly<Record<string, BimElement | null | undefined>>,
  afterOverrides: Readonly<Record<string, BimElement | null | undefined>>,
  changedIds: readonly string[],
): DiffSolidsResult {
  const beforeElements: Record<string, BimElement> = { ...baseModel.elements }
  const afterElements: Record<string, BimElement> = { ...baseModel.elements }
  for (const id of changedIds) {
    const b = beforeOverrides[id]
    if (b === null || b === undefined) delete beforeElements[id]
    else beforeElements[id] = b
    const a = afterOverrides[id]
    if (a === null || a === undefined) delete afterElements[id]
    else afterElements[id] = a
  }
  const beforeModel: ModelState = { ...baseModel, elements: beforeElements }
  const afterModel: ModelState = { ...baseModel, elements: afterElements }

  const before: Solid[] = []
  const after: Solid[] = []
  let geometricCount = 0
  for (const id of changedIds) {
    if (before.length + after.length >= MAX_DIFF_SOLIDS) break
    const bs = solidsForElement(beforeModel, id)
    const as = solidsForElement(afterModel, id)
    if (bs.length === 0 && as.length === 0) continue
    before.push(...bs)
    after.push(...as)
    geometricCount++
  }
  return { before, after, geometricCount }
}
