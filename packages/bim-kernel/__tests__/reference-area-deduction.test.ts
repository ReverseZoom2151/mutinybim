import { asElementId, freezeQuantityHandoff, measureReferenceAreaDeduction, quantityHandoff, referenceMeasurementStatus, takeoffTotals,
  REFERENCE_MEASUREMENTS_FEATURE, type Command, type DrawingUnderlay } from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const digest = `sha256:${"f".repeat(64)}`;
const pageSize = { x: 120, y: 120 };
const point = (x: number, y: number) => ({ x, y });
const rect = (x: number, y: number, w: number, h: number) => [point(x, y), point(x + w, y), point(x + w, y + h), point(x, y + h)];
const outline = rect(10, 10, 40, 30);
const opening = rect(20, 20, 10, 10);
const underlayId = asElementId("reference");
const source = { format: "pdf", provider: "local", ref: "floor", name: "Synthetic floor", page: 1, sourceDigest: digest } as const;
const calibration = { method: "two_points", a: point(10, 10), b: point(50, 10), distanceMm: 4000 } as const;
const record = {
  type: "record_reference_measurement", underlayId, measurementId: "net", label: "Floor minus opening", expectedDigest: digest,
  expectedMmPerUnit: 100, pageSize, points: outline, kind: "area", deductionPoints: opening,
} satisfies Command;
const measured = () => commit(commit(threeOffices(), { type: "place_underlay", underlayId, levelId: asElementId("lvl-1"), source }), {
  type: "calibrate_underlay", underlayId, expectedDigest: digest, calibration,
});
const view = (model: ReturnType<typeof measured>) => model.elements[underlayId] as DrawingUnderlay;

it("uses the calibrated outline routine to calculate gross 12 m², exclusion 1 m² and net 11 m²", () => {
  const expected = { gross: { kind: "area", value: 12 }, excluded: { kind: "area", value: 1 }, net: { kind: "area", value: 11 } };
  expect(measureReferenceAreaDeduction(outline, opening, pageSize, 100)).toEqual(expected);
  expect(measureReferenceAreaDeduction([...outline].reverse(), [...opening].reverse(), pageSize, 100)).toEqual(expected);
});

it("rejects outside or touching holes and concave-boundary crossings even when every hole vertex lies inside", () => {
  for (const hole of [rect(70, 20, 10, 10), rect(45, 20, 10, 10), rect(10, 20, 10, 10), outline]) {
    expect(measureReferenceAreaDeduction(outline, hole, pageSize, 100)).toMatch(/strictly inside/);
  }
  const u = [point(0, 0), point(100, 0), point(100, 100), point(70, 100), point(70, 40), point(30, 40), point(30, 100), point(0, 100)];
  expect(measureReferenceAreaDeduction(u, [point(20, 60), point(80, 60), point(20, 65)], pageSize, 100)).toMatch(/crossing its boundary/);
  expect(measureReferenceAreaDeduction(outline, [opening[0]!, opening[2]!, opening[1]!, opening[3]!], pageSize, 100)).toMatch(/Deduction outline.*crosses/);
  expect(measureReferenceAreaDeduction(outline, [opening[0]!, opening[2]!], pageSize, 100)).toMatch(/Deduction outline.*at least 3/);
});

it("records and freezes a quantity-only net row with both source outlines and unchanged model totals", () => {
  const before = measured();
  const pending = commit(before, record);
  expect(takeoffTotals(pending.elements)).toEqual(takeoffTotals(before.elements));
  const wrongDigest = `sha256:${"a".repeat(64)}`;
  const accept = { type: "review_reference_measurement", underlayId, measurementId: "net", review: "accepted", observedDigest: digest, note: "The opening and entire floor outline are visible." } as const;
  expect(tryCommit(pending, { ...accept, observedDigest: wrongDigest }).ok).toBe(false);
  const accepted = commit(pending, accept);
  const row = view(accepted).referenceMeasurements![0]!;
  expect(row).toMatchObject({ points: outline, quantity: { kind: "area", value: 11 }, deduction: { points: opening, gross: { value: 12 }, excluded: { value: 1 } }, review: "accepted" });
  const report = quantityHandoff(accepted, { observedDigests: new Map([[underlayId, digest]]) });
  expect(report.pdfMeasurements[0]).toMatchObject({ points: outline, value: 11, unit: "m2", status: "accepted", areaDeduction: { points: opening, gross: 12, excluded: 1, unit: "m2" } });
  const frozen = freezeQuantityHandoff(report);
  const replaced = commit(accepted, { type: "replace_reference_pdf", underlayId, source: { ...source, sourceDigest: wrongDigest } });
  expect(view(replaced).referenceMeasurements![0]).toEqual(row);
  expect(referenceMeasurementStatus(view(replaced), row, wrongDigest)).toBe("stale");
  expect(freezeQuantityHandoff(report)).toBe(frozen);
  const legacy = commit(before, { ...record, kind: "area", deductionPoints: undefined });
  expect(quantityHandoff(legacy).pdfMeasurements[0]).not.toHaveProperty("areaDeduction");
});

it("does not allow a deduction for a length or an older peer", () => {
  const start = measured();
  expect(tryCommit(start, { ...record, kind: "length" })).toMatchObject({ ok: false, message: expect.stringMatching(/Only an area/) });
  expect(tryCommit(start, record, (f) => f === REFERENCE_MEASUREMENTS_FEATURE))
    .toMatchObject({ ok: false, message: expect.stringMatching(/does not store PDF area deductions/) });
});
