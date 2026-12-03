import { asElementId, freezeQuantityHandoff, measureReferenceAreaDeduction, measureReferenceCompoundArea, quantityHandoff, referenceMeasurementStatus, takeoffTotals,
  REFERENCE_AREA_DEDUCTION_FEATURE, REFERENCE_COMPOUND_AREA_FEATURE, REFERENCE_MEASUREMENTS_FEATURE, type Command, type DrawingUnderlay } from "../src";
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

const opening2 = rect(35, 20, 5, 10);
const outline2 = rect(65, 10, 30, 20);
const opening3 = rect(70, 15, 10, 5);
const extra = { points: outline2, deductions: [opening3] };
const regions = [{ points: outline, deductions: [opening, opening2] }, extra];
const compound = {
  ...record, measurementId: "compound", deductionPoints: undefined,
  compoundArea: { primaryDeductions: [opening, opening2], additionalRegions: [extra] },
} satisfies Command;

it("adds separate regions and subtracts each distinct interior opening once, independent of winding", () => {
  const value = measureReferenceCompoundArea(regions, pageSize, 100);
  expect(value).toMatchObject({
    gross: { kind: "area", value: 18 }, excluded: { kind: "area", value: 2 }, net: { kind: "area", value: 16 },
    regions: [
      { points: outline, gross: { value: 12 }, excluded: { value: 1.5 }, net: { value: 10.5 }, deductions: [
        { points: opening, excluded: { value: 1 } }, { points: opening2, excluded: { value: 0.5 } },
      ] },
      { points: outline2, gross: { value: 6 }, excluded: { value: 0.5 }, net: { value: 5.5 }, deductions: [{ points: opening3, excluded: { value: 0.5 } }] },
    ],
  });
  const reversed = regions.map((r) => ({ points: [...r.points].reverse(), deductions: r.deductions.map((d) => [...d].reverse()) }));
  expect(measureReferenceCompoundArea(reversed, pageSize, 100)).toMatchObject({ net: { value: 16 } });
  const u = [point(0, 0), point(100, 0), point(100, 100), point(70, 100), point(70, 40), point(30, 40), point(30, 100), point(0, 100)];
  // Their bounding boxes overlap, but the second area sits in the U's empty notch.
  expect(measureReferenceCompoundArea([{ points: u, deductions: [] }, { points: rect(40, 60, 10, 10), deductions: [] }], pageSize, 100))
    .toMatchObject({ net: { value: 77 } });
});

it("refuses boundary crossings, shared edges or corners, nesting, and deductions against the wrong region", () => {
  for (const loop of [rect(30, 20, 5, 5), rect(25, 15, 3, 18), rect(21, 21, 3, 3), rect(30, 30, 5, 5)]) {
    expect(measureReferenceCompoundArea([{ points: outline, deductions: [opening, loop] }], pageSize, 100))
      .toMatch(/Deductions 1 and 2 must not overlap, touch, or enclose/);
  }
  for (const loop of [rect(45, 10, 10, 10), rect(50, 15, 10, 10), rect(20, 20, 5, 5), rect(50, 40, 10, 10)]) {
    expect(measureReferenceCompoundArea([regions[0]!, { points: loop, deductions: [] }], pageSize, 100))
      .toMatch(/Regions 1 and 2 must not overlap, touch, or enclose/);
  }
  expect(measureReferenceCompoundArea([{ points: outline, deductions: [opening3] }, extra], pageSize, 100))
    .toMatch(/Region 1: .*strictly inside/);
  const oversized = Array.from({ length: 198 }, (_, i) => point(i % 110, i / 2));
  expect(measureReferenceCompoundArea([{ points: oversized, deductions: [opening] }], pageSize, 100))
    .toMatch(/too many points/);
});

it("records only verified pending area evidence, freezes the complete accepted breakdown, and refuses edits without touching source records", () => {
  const start = measured();
  const before = JSON.stringify(start);
  const mismatch = `sha256:${"a".repeat(64)}`;
  const review = { type: "review_reference_measurement", underlayId, measurementId: "compound", review: "accepted", observedDigest: digest, note: "Checked each drawn area and opening." } as const;
  expect(tryCommit(start, { ...compound, expectedDigest: mismatch }).ok).toBe(false);
  expect(tryCommit(start, { ...compound, expectedMmPerUnit: 101 }).ok).toBe(false);
  expect(tryCommit(start, { ...compound, kind: "length" }).ok).toBe(false);
  expect(tryCommit(start, { ...compound, deductionPoints: opening }).ok).toBe(false);
  expect(tryCommit(start, { ...compound, compoundArea: { ...compound.compoundArea, additionalRegions: [{ points: outline, deductions: [] }] } }).ok).toBe(false);
  const olderPeer = (feature: string) => [REFERENCE_MEASUREMENTS_FEATURE, REFERENCE_AREA_DEDUCTION_FEATURE].includes(feature);
  expect(tryCommit(start, compound, olderPeer)).toMatchObject({ ok: false, message: expect.stringMatching(/does not store compound PDF areas/) });
  expect(JSON.stringify(start)).toBe(before);
  expect(view(start).referenceMeasurements).toBeUndefined();
  const pending = commit(start, compound);
  expect(tryCommit(pending, review, (f) => f !== REFERENCE_COMPOUND_AREA_FEATURE).ok).toBe(false);
  expect(tryCommit(pending, { ...review, observedDigest: mismatch }).ok).toBe(false);
  const accepted = commit(pending, review);
  expect(view(pending).referenceMeasurements![0]).toMatchObject({ review: "pending" });
  expect(takeoffTotals(accepted.elements)).toEqual(takeoffTotals(start.elements));
  expect(view(accepted).source).toEqual(view(start).source);
  expect(view(accepted).calibration).toEqual(view(start).calibration);
  const report = quantityHandoff(accepted, { observedDigests: new Map([[underlayId, digest]]) });
  expect(report.pdfMeasurements[0]).toMatchObject({
    source: { ref: "floor", digest, page: 1 }, value: 16, status: "accepted", compoundArea: {
      gross: 18, excluded: 2, net: 16, unit: "m2", regions: [
        { points: outline, gross: 12, excluded: 1.5, net: 10.5, deductions: [{ points: opening, excluded: 1 }, { points: opening2, excluded: 0.5 }] },
        { points: outline2, gross: 6, excluded: 0.5, net: 5.5, deductions: [{ points: opening3, excluded: 0.5 }] },
      ],
    },
  });
  const frozen = freezeQuantityHandoff(report);
  const replaced = commit(accepted, { type: "replace_reference_pdf", underlayId, source: { ...source, sourceDigest: mismatch } });
  expect(view(replaced).referenceMeasurements).toEqual(view(accepted).referenceMeasurements);
  expect(quantityHandoff(replaced).pdfMeasurements[0]?.status).toBe("stale");
  expect(freezeQuantityHandoff(report)).toBe(frozen);
});
