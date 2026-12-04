/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { contradictoryDocumentClaims, documentEvidenceOf, sha256HexOf, verifyDocumentEvidenceBytes, type DocumentEvidenceClaim } from '../src'

const bytes = (value: string) => new TextEncoder().encode(value)
const pin = (value: string, revisionLabel: string) => ({
  assetRef: 'same-logical-asset', digest: `sha256:${sha256HexOf(bytes(value))}`, reading: 'direct',
  locator: { kind: 'pdf_page', page: 2, region: { left: 0.1, top: 0.2, right: 0.7, bottom: 0.32 } } as const,
  claimGroup: 'clearance', revisionLabel,
} as const)

it('treats a revision label as descriptive and never substitutes the same logical asset’s latest bytes', () => {
  const prior = pin('prior', 'R01'), current = pin('updated', 'R02')
  expect(documentEvidenceOf(prior)).toEqual(prior)
  expect(verifyDocumentEvidenceBytes(prior, { assetRef: prior.assetRef, bytes: bytes('prior') })).toEqual(prior)
  expect(() => verifyDocumentEvidenceBytes(prior, { assetRef: prior.assetRef, bytes: bytes('updated') })).toThrow(/exact bytes/)
  expect(verifyDocumentEvidenceBytes(current, { assetRef: current.assetRef, bytes: bytes('updated') })).toEqual(current)
})

it('shows only explicit comparable current observations as contradictory without selecting an authority', () => {
  const a: DocumentEvidenceClaim = { id: 'a', scope: 'zone-a', value: 950, unit: 'mm', revision: 'current', anchor: pin('pdf', 'R02') }
  const b: DocumentEvidenceClaim = { ...a, id: 'b', value: 900, anchor: pin('xlsx', 'Issued 01') }
  const history: DocumentEvidenceClaim[] = [
    { ...a, id: 'superseded', revision: 'superseded', value: 800, anchor: pin('old pdf', 'R01') },
    { ...a, id: 'needs-ocr', value: 905, anchor: { ...pin('scan', 'R02'), reading: 'ocr_pending' } },
    { ...a, id: 'other field', value: 100, anchor: { ...a.anchor, claimGroup: 'height' } },
    { ...a, id: 'other unit', value: 1, unit: 'm' },
    { ...a, id: 'other scope', value: 200, scope: 'zone-b' },
    { ...a, id: 'unmarked', value: 900, anchor: { ...a.anchor, claimGroup: undefined } },
  ]
  expect([...contradictoryDocumentClaims([a, ...history])]).toEqual([])
  expect([...contradictoryDocumentClaims([a, b, ...history])].sort()).toEqual(['a', 'b'])
})
