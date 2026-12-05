import { asElementId, freezeQuantityHandoff, previewReferenceAreaCarryForward, quantityHandoff, REFERENCE_COMPOUND_AREA_FEATURE, REFERENCE_MEASUREMENTS_FEATURE, takeoffTotals,
  type Command, type DrawingUnderlay, type ModelState, type ReferenceMeasurement, type Vec2 } from "../src";
import { commit, rect, threeOffices, tryCommit } from "./q7-fixtures";

const pageSize = { x: 120, y: 120 };
const fromUnderlayId = asElementId("earlier-ref");
const underlayId = asElementId("later-ref");
const earlier = { format: "pdf", provider: "example.synthetic", ref: "floor-r1", page: 1, name: "Earlier floor", sourceDigest: "sha256:" + "1".repeat(64) } as const;
const later = { ...earlier, name: "Later floor", ref: "floor-r2", sourceDigest: "sha256:" + "2".repeat(64) };
const sourcePin = ({ provider, ref, page, sourceDigest }: typeof later) => ({ provider, ref, page, sourceDigest });
const points = rect(20, 20, 40, 45);
const earlierLoop = (loop: readonly Vec2[]) => loop.map((p) => ({ x: 70 - p.y, y: 40 + p.x }));
const holes = [rect(24, 25, 30, 30), rect(32, 34, 37, 40)];
const secondRegion = rect(55, 20, 75, 35);
const secondHole = rect(59, 24, 65, 29);
const originalPoints = earlierLoop(points);
const earlierAnchors = [{ x: 50, y: 50 }, { x: 50, y: 90 }];
const laterAnchors = [{ x: 10, y: 20 }, { x: 50, y: 20 }];
const changedRegions = [{ min: { x: 80, y: 80 }, max: { x: 90, y: 90 } }];
const note = "I compared the full floor outline. Only the note changed.";

function setup(shape: "simple" | "deduction" | "compound" = "simple") {
  let model = threeOffices();
  for (const [id, source] of [[fromUnderlayId, earlier], [underlayId, later]] as const) {
    model = commit(model, { type: "place_underlay", underlayId: id, levelId: asElementId("lvl-1"), source });
    model = commit(model, { type: "calibrate_underlay", underlayId: id, expectedDigest: source.sourceDigest,
      calibration: { method: "two_points", a: { x: 10, y: 10 }, b: { x: 50, y: 10 }, distanceMm: 4000 } });
  }
  model = commit(model, { type: "record_reference_measurement", underlayId: fromUnderlayId, measurementId: "floor", label: "Floor", kind: "area",
    points: originalPoints, pageSize, expectedDigest: earlier.sourceDigest, expectedMmPerUnit: 100,
    ...(shape === "deduction" ? { deductionPoints: earlierLoop(holes[0]!) } : {}),
    ...(shape === "compound" ? { compoundArea: {
      primaryDeductions: holes.map(earlierLoop), additionalRegions: [{ points: earlierLoop(secondRegion), deductions: [earlierLoop(secondHole)] }],
    } } : {}),
  });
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

it("does not treat incomplete compound outlines or a historical preview digest as fresh evidence", () => {
  const { model, command } = setup();
  const from = drawing(model, fromUnderlayId);
  const prior = from.referenceMeasurements![0]!;
  const extended = { ...prior, compoundArea: { regions: [], gross: prior.quantity, excluded: prior.quantity, net: prior.quantity } } satisfies ReferenceMeasurement;
  const withCompound = { ...model, elements: { ...model.elements, [fromUnderlayId]: { ...from, referenceMeasurements: [extended] } } };
  expect(tryCommit(withCompound, command)).toMatchObject({ ok: false, message: expect.stringMatching(/complete, valid set of outlines and deductions/) });
  expect(previewReferenceAreaCarryForward(model, { ...command, fromSource: { ...command.fromSource, sourceDigest: "preview-" + earlier.sourceDigest } }))
    .toMatch(/two different original PDF digests/);
});

it("recomputes both regions and all three deductions at the later pin, preserving the original and the auditable breakdown", () => {
  const { model, command } = setup("compound");
  const before = drawing(model, fromUnderlayId);
  const preview = previewReferenceAreaCarryForward(model, command);
  expect(preview).toMatchObject({ points, quantity: { value: 7.1 }, carriedFrom: { source: earlier, measurementId: "floor" }, compoundArea: {
    gross: { value: 8 }, excluded: { value: expect.closeTo(0.9, 9) }, net: { value: expect.closeTo(7.1, 9) },
    regions: [
      { points, gross: { value: 5 }, net: { value: expect.closeTo(4.4, 9) }, deductions: holes.map((outline) => ({ points: outline, excluded: { value: 0.3 } })) },
      { points: secondRegion, gross: { value: 3 }, net: { value: expect.closeTo(2.7, 9) }, deductions: [{ points: secondHole, excluded: { value: 0.3 } }] },
    ],
  } });
  expect(drawing(model).referenceMeasurements).toBeUndefined();
  const saved = commit(model, command);
  expect(drawing(saved, fromUnderlayId)).toBe(before);
  expect(drawing(saved).referenceMeasurements).toEqual([preview]);
  expect(takeoffTotals(saved.elements)).toEqual(takeoffTotals(model.elements));
  const newEvidence = quantityHandoff(saved, { observedDigests: new Map([[underlayId, later.sourceDigest]]) }).pdfMeasurements.find((r) => r.id === "floor-new");
  expect(newEvidence).toMatchObject({ source: { digest: later.sourceDigest }, status: "accepted", carriedFrom: { source: earlier },
    compoundArea: { unit: "m2", regions: [{ points, deductions: holes.map((d) => ({ points: d })) }, { points: secondRegion, deductions: [{ points: secondHole }] }] } });
  expect(tryCommit(model, command, (feature) => feature !== REFERENCE_COMPOUND_AREA_FEATURE))
    .toMatchObject({ ok: false, message: expect.stringMatching(/does not store compound PDF areas/) });
});

it("blocks every contacted region and deduction, unknown accounting, and off-page secondary scope without altering a row", () => {
  const { model, command } = setup("compound");
  const before = JSON.stringify(model);
  const contact = [
    { min: { x: 19, y: 44 }, max: { x: 23, y: 47 } }, // First outer contour
    { min: { x: 56, y: 21 }, max: { x: 58, y: 24 } }, // Material in the second region
    { min: { x: 23, y: 27 }, max: { x: 25, y: 29 } }, // First deduction boundary
    { min: { x: 36, y: 38 }, max: { x: 38, y: 40 } }, // Second deduction boundary
    { min: { x: 64, y: 25 }, max: { x: 66, y: 27 } }, // Deduction on second region
  ];
  for (const change of contact) expect(tryCommit(model, { ...command, changedRegions: [change] }))
    .toMatchObject({ ok: false, message: expect.stringMatching(/touches a marked change/) });
  const withinHole = [{ min: { x: 26, y: 26 }, max: { x: 28, y: 28 } }];
  expect(previewReferenceAreaCarryForward(model, { ...command, changedRegions: withinHole })).toMatchObject({ quantity: { value: 7.1 } });
  expect(tryCommit(model, { ...command, changedRegions: withinHole, note: "" }).ok).toBe(false);
  const laterAnchors = [{ x: 80, y: 20 }, { x: 120, y: 20 }];
  expect(tryCommit(model, { ...command, laterAnchors })).toMatchObject({ ok: false, message: expect.stringMatching(/outside the later page/) });
  const from = drawing(model, fromUnderlayId);
  const old = from.referenceMeasurements![0]!;
  const measured = old.compoundArea!;
  const corrupted = { ...old, compoundArea: { ...measured, regions: measured.regions.map((r, i) => i === 0 ? r : {
    ...r, deductions: r.deductions.map((d) => ({ ...d, excluded: { ...d.excluded, value: 0.1 } })),
  }) } };
  const broken = { ...model, elements: { ...model.elements, [fromUnderlayId]: { ...from, referenceMeasurements: [corrupted] } } };
  expect(tryCommit(broken, command)).toMatchObject({ ok: false, message: expect.stringMatching(/do not reconcile/) });
  const moved = commit(model, { type: "edit_underlay", underlayId, opacityPct: 20 });
  expect(tryCommit(moved, command)).toMatchObject({ ok: false, message: expect.stringMatching(/saved model changed/) });
  expect(JSON.stringify(model)).toBe(before);
  expect(drawing(model).referenceMeasurements).toBeUndefined();
});

it("preserves the original single-deduction receipt shape when reviewing an older area", () => {
  const { model, command } = setup("deduction");
  const saved = commit(model, command);
  expect(drawing(saved).referenceMeasurements![0]).toMatchObject({ points, quantity: { value: 4.7 },
    deduction: { points: holes[0], gross: { value: 5 }, excluded: { value: 0.3 } } });
  expect(drawing(saved).referenceMeasurements![0]).not.toHaveProperty("compoundArea");
});
