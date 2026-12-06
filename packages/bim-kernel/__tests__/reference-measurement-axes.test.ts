import { asElementId, calibrateReferenceAxes, freezeQuantityHandoff, quantityHandoff, referenceAxesKey, referenceMeasurementStatus,
  REFERENCE_MEASUREMENTS_FEATURE, REFERENCE_AXIS_CONTROL_FEATURE, type Command, type DrawingUnderlay } from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const digest = `sha256:${"f".repeat(64)}`;
const pageSize = { x: 250, y: 150 };
const underlayId = asElementId("source");
const a = { x: 20, y: 20 }, b = { x: 120, y: 20 }, c = { x: 120, y: 60 }, d = { x: 20, y: 60 };
const horizontal = { a, b, distanceMm: 4000 }, vertical = { a, b: d, distanceMm: 4000 };
const correct = { type: "calibrate_reference_measurement_axes", underlayId, expectedDigest: digest, calibrationId: "given-spans", pageSize, horizontal, vertical } as const;
const place = { type: "place_underlay", underlayId, levelId: asElementId("lvl-1"), source: {
  format: "pdf", provider: "synthetic", ref: "stretched", name: "Stretched scan", page: 1, sourceDigest: digest,
} } as const;
const get = (m: ReturnType<typeof threeOffices>) => m.elements[underlayId] as DrawingUnderlay;
const record = (expectedAxesKey?: string, kind: "area" | "length" = "length"): Command => ({
  type: "record_reference_measurement", underlayId, expectedDigest: digest, pageSize, measurementId: kind, label: kind, kind,
  points: kind === "length" ? [a, c] : [d, c, b, a], expectedAxesKey,
});

it("corrects a stretched 100-by-40 point scan of a 4 m square, preserving dimensional units, basis and old scalar receipts", () => {
  const m = commit(threeOffices(), place);
  const corrected = commit(m, correct);
  const axes = get(corrected).referenceAxes!;
  expect([axes.mmPerXUnit, axes.mmPerYUnit]).toEqual([40, 100]);
  expect(get(corrected).calibration).toBeUndefined();
  const diagonal = commit(corrected, record(referenceAxesKey(axes)));
  const measured = commit(diagonal, record(referenceAxesKey(axes), "area"));
  const [length, area] = get(measured).referenceMeasurements!;
  expect(length?.quantity).toMatchObject({ kind: "length", value: expect.closeTo(4 * Math.SQRT2) });
  expect(area?.quantity).toMatchObject({ kind: "area", value: 16 });
  const handoff = quantityHandoff(measured);
  expect(handoff.schema).toBe("mutiny.quantity-handoff/3");
  expect(JSON.parse(freezeQuantityHandoff(handoff)).pdfMeasurements[0]).toMatchObject({ axes });
  expect(quantityHandoff(m).schema).toBe("mutiny.quantity-handoff/1");
});

it("rejects off-axis, degenerate, outside and mixed calibration, and doesn't guess an unstated axis", () => {
  expect(calibrateReferenceAxes(pageSize, { ...horizontal, b: c }, vertical)).toMatch(/aligned with the page axes/);
  expect(calibrateReferenceAxes(pageSize, { ...horizontal, b: a }, vertical)).toMatch(/distinct/);
  expect(calibrateReferenceAxes(pageSize, { ...horizontal, b: { x: 280, y: 20 } }, vertical)).toMatch(/on the PDF page/);
  expect(calibrateReferenceAxes(pageSize, horizontal, { ...vertical, distanceMm: -10 })).toMatch(/positive known distance/);
  const m = commit(threeOffices(), place);
  expect(tryCommit(m, correct, (f) => f === REFERENCE_MEASUREMENTS_FEATURE)).toMatchObject({ ok: false, message: expect.stringMatching(/does not store independent PDF axis/) });
  const region: Command = { type: "edit_reference_measurement_regions", underlayId, expectedDigest: digest, pageSize,
    edit: { action: "add", regionId: "r1", label: "region", bounds: { min: a, max: c }, basis: { method: "stated_scale", scale: "1:50" } } };
  expect(tryCommit(commit(m, region), correct)).toMatchObject({ ok: false, message: expect.stringMatching(/not regional scales/) });
  const corrected = commit(m, correct);
  expect(tryCommit(corrected, region)).toMatchObject({ ok: false, message: expect.stringMatching(/not regional scales/) });
  expect(tryCommit(corrected, { ...record(), expectedMmPerUnit: 40 }).ok).toBe(false);
  expect(tryCommit(corrected, { ...record(referenceAxesKey(get(corrected).referenceAxes!)), pageSize: { ...pageSize, x: 100 } }).ok).toBe(false);
});

it("retires the prior whole-page scale and invalidates reviewed evidence on X/Y recalibration, without altering old quantities", () => {
  const m = commit(threeOffices(), place);
  const whole = commit(m, { type: "calibrate_underlay", underlayId, expectedDigest: digest, calibration: { method: "two_points", ...horizontal } });
  const legacy = commit(whole, { ...record(), measurementId: "legacy", expectedMmPerUnit: 40 });
  const corrected = commit(legacy, correct);
  const axes = get(corrected).referenceAxes!;
  const old = get(corrected).referenceMeasurements![0]!;
  expect(referenceMeasurementStatus(get(corrected), old, digest)).toBe("stale");
  const pending = commit(corrected, record(referenceAxesKey(axes)));
  const approve = { type: "review_reference_measurement", underlayId, measurementId: "length", review: "accepted", observedDigest: digest, note: "The dimension marks were verified." } as const;
  const accepted = commit(pending, approve);
  const row = get(accepted).referenceMeasurements![1]!;
  expect(referenceMeasurementStatus(get(accepted), row, digest)).toBe("accepted");
  const next = commit(accepted, { ...correct, calibrationId: "rechecked", vertical: { ...vertical, distanceMm: 5500 } });
  expect(get(next).referenceMeasurements![1]).toEqual(row);
  expect(referenceMeasurementStatus(get(next), row, digest)).toBe("stale");
  expect(tryCommit(next, correct)).toMatchObject({ ok: false, message: expect.stringMatching(/attached to past/) });
  const restored = commit(next, { ...correct, calibrationId: "back-to-original-measurements" });
  expect(referenceMeasurementStatus(get(restored), row, digest)).toBe("stale");
  const replaced = commit(accepted, { type: "replace_reference_pdf", underlayId, source: { ...place.source, sourceDigest: `sha256:${"a".repeat(64)}` } });
  expect(get(replaced).referenceAxes).toBeUndefined();
  expect(get(replaced).referenceMeasurements![1]).toEqual(row);
});

it("stores an independent diagonal as exact evidence, and refuses a mismatch without changing either axis", () => {
  const m = commit(threeOffices(), place);
  const diagonal = { a, b: c, distanceMm: Math.hypot(4000, 4000), toleranceMm: 1 };
  expect(tryCommit(m, { ...correct, diagonal }, (feature) => feature !== REFERENCE_AXIS_CONTROL_FEATURE))
    .toMatchObject({ ok: false, message: expect.stringMatching(/does not store independent PDF axis controls/) });
  expect(tryCommit(m, { ...correct, diagonal: { ...diagonal, distanceMm: 5300 } }))
    .toMatchObject({ ok: false, message: expect.stringMatching(/independent diagonal does not match/) });
  expect(tryCommit(m, { ...correct, diagonal: { ...diagonal, b } }))
    .toMatchObject({ ok: false, message: expect.stringMatching(/different X and Y coordinates/) });
  expect(get(m).referenceAxes).toBeUndefined();
  const calibrated = commit(m, { ...correct, diagonal });
  const axes = get(calibrated).referenceAxes!;
  expect(axes).toMatchObject({ mmPerXUnit: 40, mmPerYUnit: 100, diagonalControl: { ...diagonal, residualMm: 0 } });
  expect(referenceAxesKey(axes)).not.toBe(referenceAxesKey(get(commit(m, correct)).referenceAxes!));
  const measured = commit(calibrated, record(referenceAxesKey(axes)));
  expect(quantityHandoff(measured).pdfMeasurements[0]).toMatchObject({ axes });
});
