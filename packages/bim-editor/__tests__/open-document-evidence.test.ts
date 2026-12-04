/** @jest-environment jsdom */
// SPDX-License-Identifier: Apache-2.0
import { readFileSync } from 'node:fs'
import { DecompressionStream, ReadableStream } from 'node:stream/web'
import { sha256HexOf, type DocumentEvidenceAnchor } from '@permitzip/bim-kernel'
import { openDocumentEvidence, readEvidenceCsv } from '../src/editor/checklist/open-document-evidence'

Object.assign(globalThis, { DecompressionStream, ReadableStream })
const data = (name: string) => new Uint8Array(readFileSync(`packages/bim-script/examples/fixtures/${name}`))
const file = (bytes: Uint8Array, name = 'renamed-copy.xlsx') => ({
  size: bytes.length, name, arrayBuffer: async () => new Uint8Array(bytes).buffer,
})
const workbook = data('b01-synthetic-clearances.xlsx')
const anchor: DocumentEvidenceAnchor = {
  assetRef: 'b01-synthetic-clearances.xlsx',
  digest: 'sha256:411e15a6b63924403643b5357fdc8bbd50b7b8f71bc37de6f77ae55ee8e45270',
  reading: 'direct', revisionLabel: 'Issued 01', claimGroup: 'clearance',
  locator: { kind: 'worksheet_cells', sheet: 'Clearances', range: 'B2' },
}

it('reads an actual deflated workbook by its digest and releases only the requested cell', async () => {
  expect(`sha256:${sha256HexOf(workbook)}`).toBe(anchor.digest)
  const result = await openDocumentEvidence(anchor, file(workbook))
  expect(result).toEqual({ kind: 'cells', source: 'XLSX', selected: [{ address: 'B2', text: '900' }] })
  expect(JSON.stringify(result)).not.toContain('NOT SELECTED')
})

it('does not open a same-named different file, silently use another sheet, or recalculate a formula', async () => {
  await expect(openDocumentEvidence(anchor, file(data('g19-synthetic-clearances.csv'), anchor.assetRef))).rejects.toThrow('exact bytes')
  await expect(openDocumentEvidence({ ...anchor, locator: { kind: 'worksheet_cells', sheet: 'Not a worksheet', range: 'B2' } }, file(workbook))).rejects.toThrow('visible worksheet')
  await expect(openDocumentEvidence({ ...anchor, locator: { kind: 'worksheet_cells', sheet: 'Clearances', range: 'XFD16' } }, file(workbook))).rejects.toThrow('evidence range')
  await expect(openDocumentEvidence({ ...anchor, locator: { kind: 'worksheet_cells', sheet: 'Clearances', range: 'B3' } }, file(workbook))).resolves.toEqual({
    kind: 'cells', source: 'XLSX', selected: [{ address: 'B3', text: '2', storedFormulaResult: true }],
  })
})

it('preserves CSV quoted cell boundaries and omits the rest of the physical file', () => {
  const input = new TextEncoder().encode('Subject,Value,Other\r\n"line\nwrap","900, exact",NEIGHBOR\r\n')
  expect(readEvidenceCsv(input, '$B$2')).toEqual({ rows: 2, columns: 3, selected: [{ address: 'B2', text: '900, exact' }] })
})
