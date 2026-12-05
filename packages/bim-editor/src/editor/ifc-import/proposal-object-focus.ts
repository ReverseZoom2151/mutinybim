import { isBranchId, parseBranchModelId, type BimElement, type ModelState } from '@permitzip/bim-kernel'

/** Local, one-use inspection request. This is not a link that can grant access. */
export interface ProposalObjectFocus {
  readonly branchId: string
  readonly elementId: string
  readonly globalId: string
  readonly sourceVersion: string
}

const pinnedId = (id: string) => id.length > 0 && id.length <= 160 && id.trim() === id

export function proposalObjectFocus(branchId: string, elementId: string, globalId: string, sourceVersion: string): ProposalObjectFocus | null {
  if (!isBranchId(branchId) || !pinnedId(elementId) || !pinnedId(sourceVersion) || !/^[0-3][0-9A-Za-z_$]{21}$/.test(globalId)) return null
  return { branchId, elementId, globalId, sourceVersion }
}

/** An exact confirmed branch record must agree with the source and converted identity from the receipt. */
export function confirmedProposalObject(model: ModelState | null, expectedModelId: string, request: ProposalObjectFocus): BimElement | null {
  if (!model || model.modelId !== expectedModelId || parseBranchModelId(model.modelId)?.branchId !== request.branchId) return null
  const element = Object.hasOwn(model.elements, request.elementId) ? model.elements[request.elementId] : undefined
  if (!element || element.id !== request.elementId || ('deleted' in element && element.deleted) || !('provenance' in element)) return null
  return element.provenance?.ifcGlobalId === request.globalId && element.provenance.source === request.sourceVersion ? element : null
}
