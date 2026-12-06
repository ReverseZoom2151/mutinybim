import { ModelSession } from '../src/editor/model-session'
import { savedQuantityReceipt, savedQuantityReceiptCsv, savedQuantityReceiptJson } from '../src/editor/schedules/saved-quantity-receipt'
import { acknowledgedModel, changedHash, imageHash, originalHash, pageSize, unsavedModel } from './fixtures/saved-quantity-receipt'

function fixture() {
  const observations = new Map([
    ['placed', { digest: originalHash, pageSize }],
    ['swapped', { digest: changedHash, pageSize }],
    ['preview', { digest: imageHash, pageSize }],
  ])
  return savedQuantityReceipt(acknowledgedModel, observations)
}

/** Test parser with quoted field and escaped quote support, independent of the writer. */
function csvRows(csv: string): string[][] {
  const rows: string[][] = [], record: string[] = []
  let cell = '', quoted = false
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]
    if (c === '"') {
      if (quoted && csv[i + 1] === '"') { cell += '"'; i++ }
      else quoted = !quoted
    } else if (c === ',' && !quoted) {
      record.push(cell); cell = ''
    } else if (c === '\r' && csv[i + 1] === '\n' && !quoted) {
      rows.push([...record, cell]); record.length = 0; cell = ''; i++
    } else cell += c
  }
  if (quoted || cell || record.length) throw new Error('incomplete CSV')
  return rows
}

it('captures only acknowledged native quantities and current accepted evidence of each exact pin kind', () => {
  const receipt = fixture()
  expect(receipt.capture).toEqual({ modelId: 'demo-receipt', revision: 8, kind: 'acknowledged-saved-model' })
  expect(receipt.publication).toBe('local-receipt-not-issued')
  expect(receipt.nativeQuantities.find((r) => r.measure === 'qto.length')).toMatchObject({ value: 3, unit: 'm' })
  expect(savedQuantityReceipt(unsavedModel, new Map()).nativeQuantities.find((r) => r.measure === 'qto.length')?.value).toBe(24)
  expect(receipt.acceptedPdfQuantities).toEqual([
    expect.objectContaining({ measurementId: 'checked', value: 2, unit: 'm', source: expect.objectContaining({ digest: originalHash, observedDigest: originalHash, pinKind: 'host-original-pdf-sha256' }) }),
    expect.objectContaining({ measurementId: 'preview', value: 4, unit: 'm', source: expect.objectContaining({ digest: imageHash, observedDigest: imageHash, pinKind: 'verified-page-image-sha256' }) }),
  ])
  expect(receipt.excludedCounts).toEqual({ pending: 1, stale: 3, unverified: 1, omitted: 1 })
  const exclusions = new Map(receipt.excludedPdfEvidence.map((r) => [r.measurementId, r]))
  expect(exclusions.get('unavailable')).toMatchObject({ status: 'unverified', reason: 'source-not-verified' })
  expect(exclusions.get('swapped')).toMatchObject({ status: 'stale', reason: 'source-hash-changed', source: { observedDigest: changedHash } })
  expect(exclusions.get('changed-size')).toMatchObject({ status: 'stale', reason: 'page-size-changed' })
  expect(exclusions.get('old')?.source).not.toHaveProperty('observedDigest')
  expect(exclusions.get('pending')).toMatchObject({ status: 'pending' })
  for (const r of receipt.excludedPdfEvidence) expect(r).not.toHaveProperty('value')
  expect(JSON.parse(savedQuantityReceiptJson(receipt))).toEqual(receipt)
  expect(savedQuantityReceiptJson(receipt)).not.toMatch(/Do not export|"settings"|"calibration"|"points"|555|666|777|888/)
})

it('puts the same saved revision, pins, quantities and exclusions in CSV, with no executable formula text', () => {
  const receipt = fixture()
  const [header, ...rows] = csvRows(savedQuantityReceiptCsv(receipt))
  const records = rows.map((row) => Object.fromEntries(header!.map((col, i) => [col, row[i]])))
  expect(records[0]).toMatchObject({ record: 'receipt', saved_revision: '8', model_id: 'demo-receipt', publication: 'local-receipt-not-issued' })
  expect(records.filter((r) => r.record === 'native_quantity')).toHaveLength(receipt.nativeQuantities.length)
  expect(records.find((r) => r.measurement_id === 'checked')).toMatchObject({
    record: 'pdf_quantity', saved_digest: originalHash, observed_digest: originalHash, quantity: '2', unit: 'm', source_page: '1',
  })
  expect(records.filter((r) => r.record === 'excluded_pdf_evidence')).toHaveLength(receipt.excludedPdfEvidence.length)
  expect(records.find((r) => r.measurement_id === 'pending')).toMatchObject({
    record_status: 'pending', label: '\'=2+2, "pending"', quantity: '', unit: '',
  })
  expect(records.filter((r) => r.record === 'excluded_pdf_evidence').every((r) => r.quantity === '')).toBe(true)
})

it('cannot promote an accepted saved row using an observation of a different hash kind', () => {
  const receipt = savedQuantityReceipt(acknowledgedModel, new Map([['placed', { digest: imageHash, pageSize }]]))
  expect(receipt.acceptedPdfQuantities).toHaveLength(0)
  expect(receipt.excludedPdfEvidence.find((r) => r.measurementId === 'checked')).toMatchObject({
    status: 'unverified', reason: 'source-hash-kind-differs', source: { digest: originalHash, observedDigest: imageHash },
  })
})

it('cannot treat missing or empty explicitly selected placements as an unrestricted saved receipt', () => {
  for (const selection of [new Set<string>(), new Set(['placed', 'deleted'])]) {
    expect(() => savedQuantityReceipt(acknowledgedModel, new Map(), selection)).toThrow('The saved PDF placement selection is empty or changed.')
  }
})

it('requires a connected full snapshot, never a partial or optimistic subscription', () => {
  const fixtureSession = (status: string, interested: boolean, deviceOffline = false) => ({
    status, deviceOffline, client: { currentInterest: () => interested ? {} : undefined, confirmedModel: () => acknowledgedModel, view: () => unsavedModel },
  }) as unknown as ModelSession
  const saved = (status: string, interested = false, deviceOffline = false) =>
    ModelSession.prototype.confirmedQuantityModel.call(fixtureSession(status, interested, deviceOffline))
  expect(saved('live')).toBe(acknowledgedModel)
  expect(saved('live', true)).toBeNull()
  expect(saved('live', false, true)).toBeNull()
  expect(saved('catching_up')).toBeNull()
})
