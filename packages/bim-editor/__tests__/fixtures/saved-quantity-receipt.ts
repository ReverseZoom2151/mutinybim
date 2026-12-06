import { DEFAULT_SETTINGS, asElementId, asRevision, type DrawingUnderlay, type ModelState, type ReferenceMeasurement, type Wall } from '@permitzip/bim-kernel'

export const originalHash = `sha256:${'a'.repeat(64)}`
export const changedHash = `sha256:${'b'.repeat(64)}`
export const thirdHash = `sha256:${'c'.repeat(64)}`
export const imageHash = `preview-sha256:${'d'.repeat(64)}`
export const pageSize = { x: 120, y: 100 }

const source = { format: 'pdf', ref: 'placed', provider: 'local', name: 'Saved plan.pdf', page: 1, sourceDigest: originalHash } as const
const calibration = { sourceOrigin: { x: 0, y: 0 }, modelOrigin: { x: 0, y: 0 }, rotationDeg: 0, method: 'two_points', mmPerUnit: 50 } as const
const row: ReferenceMeasurement = {
  id: 'checked', label: 'Measured length', kind: 'length', points: [{ x: 20, y: 25 }, { x: 60, y: 25 }], pageSize,
  source, calibration, quantity: { kind: 'length', value: 2 }, review: 'accepted', reviewNote: 'Do not export this private review note.',
}
const drawing: DrawingUnderlay = {
  id: asElementId('placed'), kind: 'drawing_underlay', version: 1, authoredRev: {}, levelId: asElementId('level'),
  source, calibration, referenceMeasurements: [
    row,
    { ...row, id: 'changed-size', label: 'Old paper size', pageSize: { x: 125, y: 100 }, quantity: { kind: 'length', value: 888 } },
    { ...row, id: 'old', label: 'Old plan row', source: { ...source, ref: 'old-ref', sourceDigest: changedHash }, quantity: { kind: 'length', value: 777 } },
    { ...row, id: 'pending', label: '=2+2, "pending"', review: 'pending', quantity: { kind: 'length', value: 666 } },
    { ...row, id: 'omitted', label: 'Excluded manually', review: 'omitted', quantity: { kind: 'length', value: 555 } },
  ],
}
function extra(ref: string, digest: string, label: string, quantity: number, page = 1): DrawingUnderlay {
  const pin = { ...source, ref, name: `${ref}.pdf`, page, sourceDigest: digest }
  return { ...drawing, id: asElementId(ref), source: pin, referenceMeasurements: [
    { ...row, id: ref, label, source: pin, quantity: { kind: 'length', value: quantity } },
  ] }
}
const wall: Wall = {
  id: asElementId('wall'), kind: 'wall', version: 1, authoredRev: {}, partition: { level: 'Level 1', zone: 'Unit', discipline: 'architecture' },
  start: { x: 0, y: 0 }, end: { x: 3000, y: 0 }, height: 2400, thickness: 150, wallType: 'Partition',
}
export const acknowledgedModel: ModelState = {
  modelId: 'demo-receipt', revision: asRevision(8), elements: {
    placed: drawing, unavailable: extra('unavailable', changedHash, 'Unverified plan', 444),
    swapped: extra('swapped', thirdHash, 'Source differed', 333, 2),
    preview: extra('preview', imageHash, 'Preview-only sheet', 4), wall,
  }, connections: [], settings: DEFAULT_SETTINGS,
}
export const unsavedModel: ModelState = { ...acknowledgedModel, elements: {
  ...acknowledgedModel.elements, wall: { ...wall, end: { x: 24000, y: 0 } },
} }
