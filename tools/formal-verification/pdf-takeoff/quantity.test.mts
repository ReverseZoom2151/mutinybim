import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { asElementId, freezeQuantityHandoff, previewReferenceAreaCarryForward, quantityHandoff, type Command, type DrawingUnderlay, type ModelState, type Vec2 } from "@permitzip/bim-kernel";
import { PDFDocument } from "pdf-lib";
import { commit, modelOf, levelRecord, tryCommit } from "../../../packages/bim-kernel/__tests__/q7-fixtures.ts";

const PAGE = { x: 100, y: 100 };
const level = asElementId("lvl-1");
const rect = (x1: number, y1: number, x2: number, y2: number): Vec2[] => [{ x: x1, y: y1 }, { x: x2, y: y1 }, { x: x2, y: y2 }, { x: x1, y: y2 }];
type Region = { readonly points: readonly Vec2[]; readonly deductions: readonly (readonly Vec2[])[] };

const primary = {
  points: [{ x: 4, y: 4 }, { x: 24, y: 4 }, { x: 24, y: 12 }, { x: 16, y: 12 }, { x: 16, y: 24 }, { x: 4, y: 24 }],
  deductions: [rect(6, 6, 9, 10), rect(10, 14, 13, 18)],
} satisfies Region;
const extra = { points: rect(30, 8, 42, 18), deductions: [rect(33, 10, 37, 13)] } satisfies Region;

/** Count unit cells by parity over only vertical edges. Exact for these integer, axis-aligned fixtures. */
function cellInside(points: readonly Vec2[], x: number, y: number): boolean {
  let crossings = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    assert(a.x === b.x || a.y === b.y, "the occupancy reference is only for axis-aligned fixtures");
    if (a.x === b.x && a.x > x && Math.min(a.y, b.y) < y && y < Math.max(a.y, b.y)) crossings++;
  }
  return crossings % 2 !== 0;
}

function oracle(regions: readonly Region[]) {
  let gross = 0, excluded = 0, doubleCovered = 0;
  for (let y = 0.5; y < PAGE.y; y++) {
    for (let x = 0.5; x < PAGE.x; x++) {
      const containing = regions.filter((region) => cellInside(region.points, x, y));
      if (!containing.length) continue;
      gross++;
      if (containing.length > 1 || containing.some((r) => r.deductions.filter((d) => cellInside(d, x, y)).length > 1)) doubleCovered++;
      if (containing.every((r) => r.deductions.some((d) => cellInside(d, x, y)))) excluded++;
    }
  }
  return { gross, excluded, net: gross - excluded, doubleCovered };
}

async function sourcePdf(ref: string, pageNumber: number, regions: readonly Region[]) {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle(ref);
  const pages = [doc.addPage([PAGE.x, PAGE.y]), doc.addPage([PAGE.x, PAGE.y])];
  const page = pages[pageNumber - 1]!;
  for (const loop of regions.flatMap((r) => [r.points, ...r.deductions])) {
    for (let i = 0; i < loop.length; i++) page.drawLine({ start: loop[i]!, end: loop[(i + 1) % loop.length]!, thickness: 0.25 });
  }
  const bytes = await doc.save({ useObjectStreams: false });
  const sourceDigest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  return { format: "pdf", provider: "example.synthetic", ref, page: pageNumber, name: "Fixture plan", sourceDigest } as const;
}

type Source = Awaited<ReturnType<typeof sourcePdf>>;
function place(model: ModelState, id: string, source: Source, mmPerPoint: number): ModelState {
  return commit(commit(model, { type: "place_underlay", underlayId: id, levelId: level, source }), {
    type: "calibrate_underlay", underlayId: id, expectedDigest: source.sourceDigest,
    calibration: { method: "two_points", a: { x: 0, y: 0 }, b: { x: 40, y: 0 }, distanceMm: 40 * mmPerPoint },
  });
}

function recordCompound(id: string, source: Source, mmPerPoint: number, regions: readonly [Region, ...Region[]]) {
  const [first, ...rest] = regions;
  return {
    type: "record_reference_measurement", underlayId: asElementId(id), measurementId: "net", label: "Fixture area",
    expectedDigest: source.sourceDigest, expectedMmPerUnit: mmPerPoint, pageSize: PAGE, points: [...first.points], kind: "area",
    compoundArea: { primaryDeductions: first.deductions.map((d) => [...d]), additionalRegions: rest.map((r) => ({
      points: [...r.points], deductions: r.deductions.map((d) => [...d]),
    })) },
  } satisfies Command;
}

const savedDrawing = (model: ModelState, id: string) => model.elements[id] as DrawingUnderlay;

function assertArea(actual: number | undefined, expected: number): void {
  assert(actual !== undefined && Math.abs(actual - expected) < 1e-10, `expected ${expected} m², got ${actual}`);
}

test("FVR #91 — exact cell area reconciles the saved receipt at two scales and exposes double-count candidates", async () => {
  const source = await sourcePdf("area-review.pdf", 1, [primary, extra]);
  const independent = oracle([primary, extra]);
  assert.deepEqual(independent, { gross: 424, excluded: 36, net: 388, doubleCovered: 0 });
  for (const mmPerPoint of [25.4, 304.8]) {
    const model = place(modelOf([levelRecord()]), "paper", source, mmPerPoint);
    const valid = recordCompound("paper", source, mmPerPoint, [primary, extra]);
    const pending = commit(model, valid);
    const accepted = commit(pending, { type: "review_reference_measurement", underlayId: "paper", measurementId: "net", review: "accepted",
      observedDigest: source.sourceDigest, note: "Checked the two contours and all three voids." });
    const result = quantityHandoff(accepted, { observedDigests: new Map([["paper", source.sourceDigest]]) });
    assert.equal(result.pdfMeasurements.length, 1);
    const [row] = result.pdfMeasurements;
    assert(row?.compoundArea);
    assert.equal(row.unit, "m2");
    assert.equal(row.status, "accepted");
    assert.equal(row.source.digest, source.sourceDigest);
    assert.deepEqual(row.compoundArea.regions.map(({ points, deductions }) => ({ points, deductions: deductions.map((d) => d.points) })), [primary, extra]);
    const m2PerCell = (mmPerPoint / 1000) ** 2;
    assertArea(row.compoundArea.gross, independent.gross * m2PerCell);
    assertArea(row.compoundArea.excluded, independent.excluded * m2PerCell);
    assertArea(row.value, independent.net * m2PerCell);
    assertArea(row.compoundArea.net, independent.net * m2PerCell);
    assert.deepEqual(JSON.parse(freezeQuantityHandoff(result)).pdfMeasurements[0], row);

    const modelBefore = JSON.stringify(model);
    const crossingHole = { ...primary, deductions: [...primary.deductions, rect(7, 7, 10, 11)] };
    const crossingRegion = { points: rect(22, 9, 28, 14), deductions: [] };
    for (const [invalid, detail] of [[[crossingHole, extra], /Deductions .* overlap/], [[primary, crossingRegion], /Regions .* overlap/]] as const) {
      assert.equal(oracle(invalid).doubleCovered, 6);
      const refused = tryCommit(model, recordCompound("paper", source, mmPerPoint, invalid));
      assert(!refused.ok && detail.test(refused.message), JSON.stringify(refused));
    }
    assert.equal(JSON.stringify(model), modelBefore);
    assert.equal(savedDrawing(model, "paper").referenceMeasurements, undefined);
  }
});

const laterShapes = [
  { points: rect(12, 24, 32, 36), deductions: [rect(14, 26, 17, 29), rect(20, 29, 23, 31)] },
  { points: rect(40, 45, 58, 60), deductions: [rect(44, 49, 48, 52)] },
] as const;
const oldLoop = (loop: readonly Vec2[]) => loop.map(({ x, y }) => ({ x: 60 - y, y: 10 + x }));
const toPin = ({ provider, ref, page, sourceDigest }: Source) => ({ provider, ref, page, sourceDigest });

test("FVR #92 — reviewed compound area stays tied to source page, target page, and evaluated model revision", async () => {
  const earlierShapes = laterShapes.map((r) => ({ points: oldLoop(r.points), deductions: r.deductions.map(oldLoop) }));
  const [first, second] = earlierShapes;
  assert(first && second);
  const earlier = await sourcePdf("earlier.pdf", 1, earlierShapes);
  const later = await sourcePdf("later.pdf", 2, laterShapes);
  const third = await sourcePdf("not-evaluated.pdf", 2, laterShapes);
  assert.notEqual(earlier.sourceDigest, later.sourceDigest);
  assert.notEqual(third.sourceDigest, later.sourceDigest);
  const mmPerPoint = 100;
  let ready = place(place(modelOf([levelRecord()]), "old", earlier, mmPerPoint), "next", later, mmPerPoint);
  ready = commit(ready, recordCompound("old", earlier, mmPerPoint, [first, second]));
  ready = commit(ready, { type: "review_reference_measurement", underlayId: "old", measurementId: "net", review: "accepted",
    observedDigest: earlier.sourceDigest, note: "The source contours match page one." });

  const saved = JSON.stringify(ready);
  const change = {
    type: "carry_forward_reference_area", expectedModelId: ready.modelId, expectedRevision: ready.revision,
    fromUnderlayId: asElementId("old"), fromMeasurementId: "net", fromSource: toPin(earlier),
    underlayId: asElementId("next"), measurementId: "new-net", toSource: toPin(later),
    pageSize: PAGE, expectedMmPerUnit: mmPerPoint,
    earlierAnchors: [{ x: 40, y: 20 }, { x: 40, y: 60 }], laterAnchors: [{ x: 10, y: 20 }, { x: 50, y: 20 }],
    changedRegions: [{ min: { x: 75, y: 75 }, max: { x: 85, y: 85 } }], note: "Compared both regions and all deductions on page two.",
  } satisfies Command;
  const expected = oracle(laterShapes);
  assert.deepEqual(expected, { gross: 510, excluded: 27, net: 483, doubleCovered: 0 });
  const preview = previewReferenceAreaCarryForward(ready, change);
  if (typeof preview === "string") throw new Error(preview);
  assert.equal(preview.carriedFrom?.modelRevision, ready.revision);
  assert.equal(preview.source.page, 2);
  assertArea(preview.quantity.value, expected.net * 0.01);
  assert.equal(JSON.stringify(ready), saved);

  // Both wrong pages are from the same file bytes as their respective right pages.
  for (const [patch, detail] of [
    [{ fromSource: { ...change.fromSource, page: 2 } }, /earlier accepted measurement/],
    [{ toSource: { ...change.toSource, page: 1 } }, /target no longer matches/],
    [{ toSource: { ...change.toSource, sourceDigest: third.sourceDigest } }, /target no longer matches/],
    [{ changedRegions: [{ min: { x: 44, y: 50 }, max: { x: 45, y: 51 } }] }, /touches a marked change/],
  ] as const) {
    const refused = tryCommit(ready, { ...change, ...patch });
    assert(!refused.ok && detail.test(refused.message), JSON.stringify(refused));
  }
  const advanced = commit(ready, { type: "create_level", levelId: "other-level", name: "Other level", elevationMm: 3000 });
  const stale = tryCommit(advanced, change);
  assert(!stale.ok && /saved model changed/.test(stale.message));
  assert.equal(savedDrawing(advanced, "next").referenceMeasurements, undefined);
  assert.equal(JSON.stringify(ready), saved);

  const applied = commit(ready, change);
  assert.equal(applied.revision, ready.revision + 1);
  assert.deepEqual(savedDrawing(applied, "old"), savedDrawing(ready, "old"));
  assert.deepEqual(savedDrawing(applied, "next").referenceMeasurements, [preview]);
  const handoff = quantityHandoff(applied, { observedDigests: new Map([["old", earlier.sourceDigest], ["next", later.sourceDigest]]) });
  const carried = JSON.parse(freezeQuantityHandoff(handoff)).pdfMeasurements.find((r: { id: string }) => r.id === "new-net");
  assert(carried);
  assert.equal(carried.carriedFrom.modelRevision, ready.revision);
  assert.equal(carried.carriedFrom.source.page, 1);
  assert.equal(carried.source.page, 2);
  assert.equal(carried.source.digest, later.sourceDigest);
  assert.equal(carried.status, "accepted");
  assertArea(carried.value, expected.net * 0.01);
});
