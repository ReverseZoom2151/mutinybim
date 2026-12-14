// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod'
import { canonicalJson, payloadDigest, projectModelForAudience, type ModelState } from '@permitzip/bim-kernel'
import { MAX_REVIEW_IFC_BYTES, pairIssuedIfc, reviewBcf } from '@permitzip/bim-ifc'
import { evaluateClashes, savedOrthogonalCamera } from '@permitzip/bim-script'

const receiptSchema = z.object({
  modelId: z.string(), revision: z.number().int(), fileName: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9._-]{0,92}\.ifc$/i),
  project: z.object({ id: z.string(), name: z.string(), number: z.string().optional() }),
  timeStamp: z.string().datetime(), ifcDigest: z.string(), snapshotDigest: z.string(), findingId: z.string(),
})

/** A receipt supplies replay inputs only. Permission comes from the live editor session. */
export function captureBcf(model: ModelState, authorized: boolean, receiptText: string, fileName: string, issued: Uint8Array, viewId: string) {
  if (!authorized) throw new Error('Open a saved model with edit permission before capturing a viewpoint.')
  if (issued.byteLength > MAX_REVIEW_IFC_BYTES) throw new Error('Choose an IFC up to 16 MiB.')
  let parsed: unknown
  try { parsed = JSON.parse(receiptText) } catch { parsed = null }
  const result = receiptSchema.safeParse(parsed)
  if (!result.success) throw new Error('Paste the bcf_receipt object from the BCF export metadata.')
  const receipt = result.data
  const shared = projectModelForAudience(model)
  if (receipt.modelId !== shared.modelId || receipt.revision !== shared.revision ||
    receipt.snapshotDigest !== payloadDigest(new TextEncoder().encode(canonicalJson(shared)))) {
    throw new Error('The saved model or revision differs from the receipt. Export the pair again.')
  }
  if (receipt.fileName !== fileName || receipt.ifcDigest !== payloadDigest(issued)) throw new Error('Choose the exact IFC named in this receipt.')
  const camera = savedOrthogonalCamera(shared, viewId)
  const paired = pairIssuedIfc({ model: shared, project: receipt.project, timeStamp: receipt.timeStamp, fileName }, issued, fileName)
  const finding = evaluateClashes(shared).find((row) => row.id === receipt.findingId)
  if (!finding) throw new Error('The receipt finding is unavailable on this saved revision.')
  const captured = reviewBcf(shared, paired, finding, camera)
  return { ...captured, message: finding.message, digest: paired.ifcSha256, fileName: fileName.replace(/\.ifc$/i, '-view.bcfzip') }
}
