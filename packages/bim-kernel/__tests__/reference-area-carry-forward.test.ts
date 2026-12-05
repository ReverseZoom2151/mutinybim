import { asElementId, freezeQuantityHandoff, previewReferenceAreaCarryForward, quantityHandoff, REFERENCE_MEASUREMENTS_FEATURE, takeoffTotals,
  type Command, type DrawingUnderlay, type ModelState, type ReferenceMeasurement } from "../src";
import { commit, rect, threeOffices, tryCommit } from "./q7-fixtures";

const pageSize = { x: 120, y: 120 };
const fromUnderlayId = asElementId("earlier-ref");
const underlayId = asElementId("later-ref");
const earlier = { format: "pdf", provider: "example.synthetic", ref: "floor-r1", page: 1, name: "Earlier floor", sourceDigest: "sha256:" + "1".repeat(64) } as const;
const later = { ...earlier, name: "Later floor", ref: "floor-r2", sourceDigest: "sha256:" + "2".repeat(64) };
const sourcePin = ({ provider, ref, page, sourceDigest }: typeof later) => ({ provider, ref, page, sourceDigest });
const points = rect(20, 20, 40, 45);
const originalPoints = points.map((p) => ({ x: 70 - p.y, y: 40 + p.x }));
const earlierAnchors = [{ x: 50, y: 50 }, { x: 50, y: 90 }];
const laterAnchors = [{ x: 10, y: 20 }, { x: 50, y: 20 }];
const changedRegions = [{ min: { x: 80, y: 80 }, max: { x: 90, y: 90 } }];
const note = "I compared the full floor outline. Only the note changed.";

function setup() {
  let model = threeOffices();
  for (const [id, source] of [[fromUnderlayId, earlier], [underlayId, later]] as const) {
    model = commit(model, { type: "place_underlay", underlayId: id, levelId: asElementId("lvl-1"), source });
    model = commit(model, { type: "calibrate_underlay", underlayId: id, expectedDigest: source.sourceDigest,
      calibration: { method: "two_points", a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, distanceMm: 4000 } });
  }
  model = commit(model, { type: "record_reference_measurement", underlayId: fromUnderlayId, measurementId: "floor", label: "Floor", kind: "area",
    points: originalPoints, pageSize, expectedDigest: earlier.sourceDigest, expectedMmPerUnit: 100 });
  model = commit(model, { type: "review_reference_measurement", underlayId: fromUnderlayId, measurementId: "floor", review: "accepted",
    observedDigest: earlier.sourceDigest, note: "Original approval." });
  const command = {
    type: "carry_forward_reference_area", expectedModelId: model.modelId, expectedRevision: model.revision,
    fromUnderlayId, fromMeasurementId: "floor", fromSource: sourcePin(earlier), underlayId, measurementId: "floor-new", toSource: sourcePin(later),
    pageSize, expectedMmPerUnit: 100, earlierAnchors, laterAnchors, changedRegions, note,
  } satisfies Command;
  return { model, command };
}

const drawing = (model: ModelState, id = underlayId) => model.elements[id] as DrawingUnderlay;

it("previews and records a separately accepted 5 m² area on the rotated target without touching original evidence", () => {
  const { model, command } = setup();
  const original = JSON.stringify(model);
  const planned = previewReferenceAreaCarryForward(model, command);
  expect(planned).toMatchObject({
    id: "floor-new", source: later, review: "accepted", quantity: { kind: "area", value: 5 }, points,
    carriedFrom: { source: earlier, underlayId: fromUnderlayId, measurementId: "floor", modelRevision: model.revision,
      earlierAnchors, laterAnchors, changedRegions, previousQuantity: { kind: "area", value: 5 }, reviewReason: note },
  });
  expect(JSON.stringify(model)).toBe(original);
  expect(drawing(model).referenceMeasurements).toBeUndefined();
  const saved = commit(model, command);
  expect(drawing(saved, fromUnderlayId)).toBe(drawing(model, fromUnderlayId));
  expect(drawing(saved).referenceMeasurements).toEqual([planned]);
  expect(drawing(saved).source).toEqual(later);
  expect(drawing(saved).calibration).toEqual(drawing(model).calibration);
  expect(takeoffTotals(saved.elements)).toEqual(takeoffTotals(model.elements));
  const frozen = freezeQuantityHandoff(quantityHandoff(saved, { observedDigests: new Map([[underlayId, later.sourceDigest]]) }));
  expect(JSON.parse(frozen).pdfMeasurements).toEqual(expect.arrayContaining([expect.objectContaining({
    id: "floor-new", value: 5, status: "accepted", carriedFrom: expect.objectContaining({ source: earlier, reviewReason: note }),
  })]));
  const omitted = commit(saved, { type: "review_reference_measurement", underlayId, measurementId: "floor-new", review: "omitted", note: "Later superseded" });
  expect(drawing(omitted).referenceMeasurements?.[0]?.carriedFrom).toEqual(drawing(saved).referenceMeasurements?.[0]?.carriedFrom);
  expect(drawing(omitted, fromUnderlayId)).toBe(drawing(model, fromUnderlayId));
  expect(tryCommit(saved, { ...command, expectedRevision: saved.revision, measurementId: "another" })).toMatchObject({ ok: false, message: expect.stringMatching(/already recorded/) });
});

it("refuses a stale revision, wrong pin or scale, unsupported peer, or a marked region inside or crossing the area", () => {
  const { model, command } = setup();
  const unchanged = JSON.stringify(model);
  const wrongDigest = "sha256:" + "3".repeat(64);
  const cases = [
    { patch: { fromSource: { ...command.fromSource, ref: "similar" } }, reason: /earlier accepted measurement/ },
    { patch: { toSource: { ...command.toSource, sourceDigest: wrongDigest } }, reason: /target no longer matches/ },
    { patch: { expectedMmPerUnit: 105 }, reason: /verify the later page's scale/ },
    { patch: { changedRegions: [{ min: { x: 21, y: 22 }, max: { x: 22, y: 24 } }] }, reason: /touches a marked change/ },
    { patch: { changedRegions: [{ min: { x: 19, y: 23 }, max: { x: 41, y: 24 } }] }, reason: /touches a marked change/ },
    { patch: { laterAnchors: [{ x: 100, y: 100 }, { x: 120, y: 100 }] }, reason: /anchor spans do not agree/ },
    { patch: { laterAnchors: [{ x: 80, y: 100 }, { x: 120, y: 100 }] }, reason: /outside the later page/ },
  ];
  for (const { patch, reason } of cases) expect(tryCommit(model, { ...command, ...patch })).toMatchObject({ ok: false, message: expect.stringMatching(reason) });
  const moved = commit(model, { type: "edit_underlay", underlayId, opacityPct: 20 });
  expect(tryCommit(moved, command)).toMatchObject({ ok: false, message: expect.stringMatching(/saved model changed/) });
  expect(tryCommit(model, command, (feature) => feature === REFERENCE_MEASUREMENTS_FEATURE))
    .toMatchObject({ ok: false, message: expect.stringMatching(/does not store reviewed PDF carry-forwards/) });
  expect(JSON.stringify(model)).toBe(unchanged);
});

it("does not treat a compound outline or a historical preview digest as fresh simple evidence", () => {
  const { model, command } = setup();
  const from = drawing(model, fromUnderlayId);
  const extended = { ...from.referenceMeasurements![0]!, compoundArea: { regions: [] } } satisfies ReferenceMeasurement & { compoundArea: unknown };
  const withCompound = { ...model, elements: { ...model.elements, [fromUnderlayId]: { ...from, referenceMeasurements: [extended] } } };
  expect(tryCommit(withCompound, command)).toMatchObject({ ok: false, message: expect.stringMatching(/simple area outline without deductions/) });
  expect(previewReferenceAreaCarryForward(model, { ...command, fromSource: { ...command.fromSource, sourceDigest: "preview-" + earlier.sourceDigest } }))
    .toMatch(/two different original PDF digests/);
});
