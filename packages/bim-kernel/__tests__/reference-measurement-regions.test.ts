import {
  freezeQuantityHandoff, quantityHandoff, referenceMeasurementStatus, referenceRegionFor, referenceRegionKey, takeoffTotals,
  REFERENCE_MEASUREMENTS_FEATURE, type Command, type DrawingUnderlay, type ReferenceMeasurementRegion, type Vec2,
} from "../src";
import { commit, threeOffices, tryCommit } from "./q7-fixtures";

const digest = `sha256:${"f".repeat(64)}`;
const pageSize = { x: 200, y: 120 };
const underlayId = "reference-plan";
const source = { format: "pdf", provider: "demo", ref: "floor-plan", page: 1, name: "Synthetic floor plan", sourceDigest: digest } as const;
const point = (x: number, y: number): Vec2 => ({ x, y });
const bounds = (x: number, y: number, width: number, height: number) => ({ min: point(x, y), max: point(x + width, y + height) });
const add = (regionId: string, area: ReturnType<typeof bounds>, distanceMm: number): Extract<Command, { type: "edit_reference_measurement_regions" }> => ({
  type: "edit_reference_measurement_regions", underlayId, expectedDigest: digest, pageSize,
  edit: { action: "add", regionId, label: regionId, bounds: area, basis: {
    method: "two_points", a: area.min, b: point(area.min.x + 10, area.min.y), distanceMm,
  } },
});
const left = add("Plan", bounds(0, 0, 80, 100), 200);
const right = add("Detail", bounds(100, 0, 80, 100), 900);
const page = (place = threeOffices()) => commit(place, {
  type: "place_underlay", underlayId, levelId: Object.values(place.elements).find((e) => e.kind === "level")!.id, source,
});
const view = (model: ReturnType<typeof page>) => model.elements[underlayId] as DrawingUnderlay;
const prepare = (model = page()) => commit(commit(model, left), right);
const record = (measurementId: string, points: Vec2[], region?: ReferenceMeasurementRegion, kind: "length" | "area" | "count" = "length"): Command => ({
  type: "record_reference_measurement", underlayId, expectedDigest: digest, expectedMmPerUnit: region?.mmPerUnit ?? 20, measurementId, pageSize, kind, label: measurementId, points,
  ...(region ? { expectedRegionKey: referenceRegionKey(region) } : {}),
});

it("measures equal PDF lengths and areas with two independent scalar scales without changing the model takeoff or overlay", () => {
  const original = page();
  const start = prepare(original);
  const [a, b] = view(start).referenceRegions!.regions;
  expect(a?.mmPerUnit).toBe(20);
  expect(b?.mmPerUnit).toBe(90);
  const one = commit(start, record("Plan run", [point(10, 10), point(40, 10)], a));
  const two = commit(one, record("Detail run", [point(110, 10), point(140, 10)], b));
  const three = commit(two, record("Detail area", [point(110, 10), point(130, 10), point(130, 20), point(110, 20)], b, "area"));
  const rows = view(three).referenceMeasurements!;
  expect(rows.map((r) => r.quantity.kind)).toEqual(["length", "length", "area"]);
  expect(rows.map((r) => r.quantity.value)).toEqual([expect.closeTo(0.6), expect.closeTo(2.7), expect.closeTo(1.62)]);
  expect(view(three).calibration).toBeUndefined();
  expect(takeoffTotals(three.elements)).toEqual(takeoffTotals(original.elements));
  const frozen = quantityHandoff(three);
  expect(frozen.schema).toBe("mutiny.quantity-handoff/2");
  expect(JSON.parse(freezeQuantityHandoff(frozen))).toEqual(frozen);
  expect(frozen.pdfMeasurements.find((r) => r.id === "Detail area")).toMatchObject({ region: b });
  expect(frozen.pdfMeasurements.find((r) => r.id === "Detail area")).not.toHaveProperty("calibration");
});

it("refuses overlapping rectangles, invalid bounds, outside calibration points and unsupported peers", () => {
  const original = page();
  const m = prepare(original);
  expect(tryCommit(m, add("Overlap", bounds(70, 5, 40, 50), 200))).toMatchObject({ ok: false, message: expect.stringMatching(/must not overlap/) });
  expect(tryCommit(m, add("Off page", bounds(110, 100, 50, 50), 200))).toMatchObject({ ok: false, message: expect.stringMatching(/entirely on the PDF/) });
  expect(tryCommit(m, add("Too narrow", bounds(85, 10, 3, 10), 200))).toMatchObject({ ok: false, message: expect.stringMatching(/both known-distance points/) });
  if (left.edit.action !== "add") throw new Error("Invalid region fixture");
  for (const scale of ["1:0", "NTS", '1/0" = 1\'']) {
    const invalid = { ...left, edit: { ...left.edit, basis: { method: "stated_scale", scale } } } as const;
    expect(tryCommit(original, invalid)).toMatchObject({ ok: false, message: expect.stringMatching(/valid printed scale/) });
  }
  const printed = commit(original, { ...left, edit: { ...left.edit, basis: { method: "stated_scale", scale: "1:50" } } });
  expect(view(printed).referenceRegions?.regions[0]?.mmPerUnit).toBeCloseTo(50 * 25.4 / 72);
  expect(tryCommit(original, left, (f) => f === REFERENCE_MEASUREMENTS_FEATURE)).toMatchObject({ ok: false, message: expect.stringMatching(/does not store PDF measurement regions/) });
});

it("refuses outside and cross-region traces, including an edge or filled area contacting a conflicting region with no picked points in it", () => {
  const m = prepare();
  const config = view(m).referenceRegions!;
  const [region] = config.regions;
  expect(tryCommit(m, record("Crossed", [point(10, 10), point(120, 10)], region))).toMatchObject({ ok: false, message: expect.stringMatching(/stay inside one/) });
  expect(tryCommit(m, record("In gap", [point(85, 10), point(95, 10)], region))).toMatchObject({ ok: false, message: expect.stringMatching(/stay inside one/) });
  expect(tryCommit(m, record("Page fallback", [point(10, 10), point(20, 10)]))).toMatchObject({ ok: false, message: expect.stringMatching(/region has changed/) });
  expect(region).toBeDefined();
  // Defensive read path for a previously stored/converted configuration with a conflicting inset.
  const inset = { ...region!, id: "inset", label: "Inset", bounds: bounds(30, 30, 15, 15) };
  const conflict = { ...config, regions: [...config.regions, inset] };
  expect(referenceRegionFor(conflict, "length", [point(10, 40), point(60, 40)], pageSize)).toMatch(/touches more than one/);
  expect(referenceRegionFor(conflict, "area", [point(10, 10), point(60, 10), point(60, 60), point(10, 60)], pageSize)).toMatch(/touches more than one/);
  expect(referenceRegionFor(conflict, "length", [point(10, 20), point(60, 20)], pageSize)).toBe(region);
  const touching = commit(m, add("Adjacent", bounds(80, 70, 20, 20), 300));
  expect(tryCommit(touching, record("Shared edge", [point(70, 75), point(80, 75)], region))).toMatchObject({ ok: false, message: expect.stringMatching(/touches more than one/) });
});

it("preserves old receipts and never revives one after removing its region, even after the last is removed", () => {
  const whole = commit(page(), { type: "calibrate_underlay", underlayId, expectedDigest: digest,
    calibration: { method: "two_points", a: point(10, 10), b: point(20, 10), distanceMm: 200 } });
  const legacy = commit(whole, record("Whole page", [point(10, 15), point(25, 15)]));
  const originalReceipt = freezeQuantityHandoff(quantityHandoff(legacy));
  expect(JSON.parse(originalReceipt).schema).toBe("mutiny.quantity-handoff/1");
  const legacyRow = view(legacy).referenceMeasurements![0]!;
  const edited = commit(legacy, left);
  const region = view(edited).referenceRegions!.regions[0]!;
  expect(referenceMeasurementStatus(view(edited), legacyRow, digest)).toBe("stale");
  const pending = commit(edited, record("Measured", [point(10, 20), point(20, 20)], region));
  const approve: Command = { type: "review_reference_measurement", underlayId, measurementId: "Measured", review: "accepted", observedDigest: digest, note: "Read the source." };
  const accepted = commit(pending, approve);
  const measured = view(accepted).referenceMeasurements![1]!;
  expect(referenceMeasurementStatus(view(accepted), measured, digest)).toBe("accepted");
  expect(referenceMeasurementStatus(view(commit(accepted, right)), measured, digest)).toBe("accepted");
  const removed = commit(accepted, { type: "edit_reference_measurement_regions", underlayId, expectedDigest: digest, pageSize, edit: { action: "remove", regionId: region.id } });
  expect(view(removed).referenceMeasurements).toEqual([legacyRow, measured]);
  expect(referenceMeasurementStatus(view(removed), measured, digest)).toBe("stale");
  expect(tryCommit(removed, { ...approve, note: "Try again." }).ok).toBe(false);
  expect(tryCommit(removed, left)).toMatchObject({ ok: false, message: expect.stringMatching(/attached to past measurements/) });
  expect(tryCommit(removed, record("No fallback", [point(10, 10), point(20, 10)])).ok).toBe(false);
  const replaced = commit(accepted, { type: "replace_reference_pdf", underlayId, source: { ...source, sourceDigest: `sha256:${"a".repeat(64)}` } });
  expect(view(replaced).referenceRegions).toBeUndefined();
  expect(view(replaced).referenceMeasurements).toEqual([legacyRow, measured]);
  expect(referenceMeasurementStatus(view(replaced), measured, view(replaced).source.sourceDigest)).toBe("stale");
  expect(freezeQuantityHandoff(quantityHandoff(legacy))).toBe(originalReceipt);
});

it("keeps three adjacent named scales independent and refuses to reuse their exact receipts after source replacement", () => {
  const start = commit(prepare(), add("Annex", bounds(80, 0, 20, 100), 400));
  const [plan, detail, annex] = view(start).referenceRegions!.regions;
  const samples = [
    { id: "plan interior", region: plan, points: [point(10, 10), point(25, 10)], expected: 0.3 },
    { id: "annex interior", region: annex, points: [point(82, 10), point(97, 10)], expected: 0.6 },
    { id: "detail interior", region: detail, points: [point(110, 10), point(125, 10)], expected: 1.35 },
  ];
  let model = start;
  for (const { id, region, points, expected } of samples) {
    model = commit(model, record(id, points, region));
    expect(view(model).referenceMeasurements?.at(-1)?.quantity.value).toBeCloseTo(expected);
    model = commit(model, { type: "review_reference_measurement", underlayId, measurementId: id,
      review: "accepted", observedDigest: digest, note: "The original regional span was verified." });
  }
  expect(tryCommit(model, record("Cross both seams", [point(60, 10), point(130, 10)], plan)).ok).toBe(false);
  const oldRows = view(model).referenceMeasurements!;
  const newDigest = `sha256:${"5".repeat(64)}`;
  const changed = commit(model, { type: "replace_reference_pdf", underlayId, source: { ...source, sourceDigest: newDigest } });
  expect(view(changed).referenceMeasurements).toEqual(oldRows);
  expect(oldRows.map((row) => referenceMeasurementStatus(view(changed), row, newDigest))).toEqual(["stale", "stale", "stale"]);
});
