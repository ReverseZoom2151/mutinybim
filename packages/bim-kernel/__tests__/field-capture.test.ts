/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { deflateSync } from "node:zlib";
import { asElementId, asRevision, DEFAULT_SETTINGS, confirmFieldCapture, confirmFieldCoverage, prepareFederationMilestone, prepareFieldCapture, previewFieldCoverage, reviewFieldCoveragePose, sha256HexOf, type FieldCapturePlan, type ModelState } from "../src";

function crc32(data: Uint8Array): number {
  let state = -1;
  for (const byte of data) {
    state ^= byte;
    for (let bit = 0; bit < 8; bit++) state = (state >>> 1) ^ (state & 1 ? 0xedb88320 : 0);
  }
  return (~state) >>> 0;
}
function png(width: number, height: number) {
  const chunk = (id: string, value: Uint8Array) => {
    const raw = Buffer.concat([Buffer.from(id), value]);
    const out = Buffer.alloc(raw.length + 8);
    out.writeUInt32BE(value.byteLength, 0); raw.copy(out, 4); out.writeUInt32BE(crc32(raw), out.length - 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 0;
  const raster = Buffer.alloc((width + 1) * height);
  for (const [x, y] of [[25,25], [75,25], [25,55], [75,55], [50,40], [60,40]]) {
    if (x! < width && y! < height) raster[y! * (width + 1) + x! + 1] = 255;
  }
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(raster)), chunk("IEND", Buffer.alloc(0))]);
}

const model: ModelState = { modelId: "sample", revision: asRevision(3), settings: DEFAULT_SETTINGS, connections: [], elements: {
  "wall-a": { id: asElementId("wall-a"), kind: "wall", version: 1, authoredRev: {}, start: { x: 0, y: 0 },
    end: { x: 1000, y: 0 }, height: 2700, thickness: 100, wallType: "test" },
} };
const originalModel = new TextEncoder().encode(JSON.stringify(model));
const host = { bytesFor: () => originalModel, modelFrom: (raw: Uint8Array) => JSON.parse(new TextDecoder().decode(raw)) as ModelState };
const source = { id: "design", modelId: "sample", revision: 3, contentSha256: sha256HexOf(originalModel), discipline: "layout",
  registration: { coordinateSetupId: "grid1", translationMm: [0, 0, 0], rotationDeg: 0 } };
const observedOn = "2026-03-06";
const photo = png(100, 80);
const xyz = new TextEncoder().encode("0 0 0\n1 0 0\n0 2 0\n0 0 3\n0.5 0.25 0.75\n0.75 0.25 0.75\n");
const ply = new TextEncoder().encode("ply\nformat ascii 1.0\ncomment ordered columns are explicit\nelement vertex 6\nproperty float z\nproperty double x\nproperty float y\nproperty uchar confidence\nend_header\n0 0 0 255\n0 1 0 255\n0 0 2 255\n3 0 0 200\n0.75 0.5 0.25 255\n0.75 0.75 0.25 255\n");
const scanPlan: Extract<FieldCapturePlan["registration"], { kind: "scan" }> = {
  kind: "scan", format: "xyz", sourceUnit: "m", maximumResidual: { value: 0.5, unit: "cm" }, controls: [
    { id: "origin", vertexIndex: 0, source: [0, 0, 0], modelMm: [100, 200, 300] },
    { id: "a", vertexIndex: 1, source: [1, 0, 0], modelMm: [100, 1_200, 300] },
    { id: "b", vertexIndex: 2, source: [0, 2, 0], modelMm: [-1_900, 200, 300] },
    { id: "held-out", vertexIndex: 3, source: [0, 0, 3], modelMm: [100, 200, 3_300] },
  ],
};
const photoPlan: Extract<FieldCapturePlan["registration"], { kind: "photo" }> = {
  kind: "photo", format: "png", cameraCalibrationRef: "lens-review", image: { widthPx: 100, heightPx: 80, focalXPx: 500, focalYPx: 500, principalXPx: 50, principalYPx: 40 },
  pose: { eyeMm: [0, 0, 0], lookAtMm: [0, 1_000, 0], up: [0, 0, 1] }, maximumResidualPx: 1,
  controls: [
    { id: "a", modelMm: [-50, 1_000, 30], imagePx: [25, 25] }, { id: "b", modelMm: [50, 1_000, 30], imagePx: [75, 25] },
    { id: "c", modelMm: [-50, 1_000, -30], imagePx: [25, 55] }, { id: "d", modelMm: [50, 1_000, -30], imagePx: [75, 55] },
  ],
};
function inputs(bytes: Uint8Array, registration: FieldCapturePlan["registration"]) {
  const artifact = { id: "raw-evidence", revision: "1", sha256: sha256HexOf(bytes) };
  const milestone = prepareFederationMilestone({ projectId: "demo", frameId: "zero", milestoneId: "survey", reviewedOn: "2026-03-07", sources: [source],
    members: [{ id: "grid-a", sourceId: source.id, elementId: "wall-a", state: "reviewed", reviewRef: "source-review-1" }], activities: [], observations: [
      { memberId: "grid-a", date: observedOn, state: "in-progress", evidenceRef: "sha256:" + artifact.sha256 },
    ] });
  return { milestone, plan: { id: "capture-1", frameId: "zero", coordinateSetupId: "grid1", memberId: "grid-a", observedOn, artifact, registration } };
}

it("keeps photo controls, camera orientation and independently read PNG dimensions on an exact reviewed attachment", () => {
  const { milestone, plan } = inputs(photo, photoPlan);
  const before = JSON.stringify(milestone);
  const review = prepareFieldCapture(milestone, plan);
  expect(review.accuracy).toMatchObject({ kind: "photo", measuredMaximumPx: 0, withinTolerance: true, cameraAxes: [[1, 0, 0], [0, 0, 1], [0, 1, 0]] });
  const result = confirmFieldCapture(milestone, plan, { reviewRef: "checked-1", expectedSha256: review.sha256 }, photo);
  expect(result).toMatchObject({ format: "mutiny-reviewed-field-capture/v1", reviewRef: "checked-1", candidate: review });
  expect(JSON.stringify(milestone)).toBe(before);
  expect(JSON.stringify(result)).not.toContain(photo.toString("base64"));
  expect(() => confirmFieldCapture(milestone, plan, { reviewRef: "checked-1", expectedSha256: review.sha256 }, png(80, 80))).toThrow(/original capture digest/);
  const bad = { ...plan, registration: { ...photoPlan, image: { ...photoPlan.image, widthPx: 80 } } };
  expect(() => confirmFieldCapture(milestone, bad, { reviewRef: "checked-1", expectedSha256: prepareFieldCapture(milestone, bad).sha256 }, photo)).toThrow(/original photo dimensions/);
});

it.each([["XYZ", xyz, "xyz"], ["PLY", ply, "ply-ascii"]] as const)("pins source vertices and a withheld 3D scan control on %s", (_, file, format) => {
  const { milestone, plan } = inputs(file, { ...scanPlan, format });
  const candidate = prepareFieldCapture(milestone, plan);
  expect(candidate.accuracy).toMatchObject({ kind: "scan", measuredMaximumMm: 0, maximumResidualMm: 5, withinTolerance: true,
    sourceAxes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], modelAxes: [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
    controls: [expect.objectContaining({ usedForFit: true }), expect.objectContaining({ usedForFit: true }), expect.objectContaining({ usedForFit: true }),
      expect.objectContaining({ id: "held-out", usedForFit: false })] });
  expect(confirmFieldCapture(milestone, plan, { reviewRef: "measured", expectedSha256: candidate.sha256 }, file).candidate).toEqual(candidate);
  const offset = { ...plan, registration: { ...scanPlan, format, controls: scanPlan.controls.map((p, i) => i === 3 ? { ...p, vertexIndex: 5 } : p) } };
  expect(() => confirmFieldCapture(milestone, offset, { reviewRef: "measured", expectedSha256: prepareFieldCapture(milestone, offset).sha256 }, file)).toThrow(/not match its exact source vertex/);
});

it("does not accept stale source observations, changed plans, mirrored controls, or unmeasured geometry", () => {
  const { milestone, plan } = inputs(xyz, scanPlan);
  const original = prepareFieldCapture(milestone, plan);
  expect(() => prepareFieldCapture(milestone, { ...plan, coordinateSetupId: "other-grid" })).toThrow(/coordinate setup/);
  const stale = prepareFederationMilestone({ ...milestone.plan, sources: [{ ...source, revision: 4 }] });
  expect(() => confirmFieldCapture(stale, plan, { reviewRef: "stale", expectedSha256: original.sha256 }, xyz)).toThrow(/review the current registration/i);
  const mirrored = { ...plan, registration: { ...scanPlan, controls: scanPlan.controls.map((p, i) => i === 3 ? { ...p, modelMm: [100, 200, -2_700] } : p) } };
  const falseFit = prepareFieldCapture(milestone, mirrored);
  expect(falseFit.accuracy).toMatchObject({ measuredMaximumMm: 6_000, withinTolerance: false });
  expect(() => confirmFieldCapture(milestone, mirrored, { reviewRef: "bad", expectedSha256: original.sha256 }, xyz)).toThrow(/review the current registration/i);
  expect(() => confirmFieldCapture(milestone, mirrored, { reviewRef: "bad", expectedSha256: falseFit.sha256 }, xyz)).toThrow(/exceed the stated tolerance/);
  const flat = { ...plan, registration: { ...scanPlan, controls: scanPlan.controls.map((p, i) => i === 3 ? { ...p, modelMm: [1_000, 1_000, 300] } : p) } };
  expect(() => prepareFieldCapture(milestone, flat)).toThrow(/outside the plane/);
});

it.each([["XYZ", xyz, "xyz"], ["PLY", ply, "ply-ascii"]] as const)("retains matched, unmatched, obscured and unread observations from %s", (_, file, format) => {
  const { milestone, plan } = inputs(file, { ...scanPlan, format });
  const pose = reviewFieldCoveragePose(model, milestone, plan);
  expect(pose).toMatchObject({ stage: "pose_only", captureBytesVerified: false, nativeFileBytesVerified: false });
  const coverage = { expectedPoseSha256: pose.candidate.sha256, targets: [
    { id: "match", state: "scan_point", vertexIndex: 4, expectedMm: [-150, 700, 1050] },
    { id: "mismatch", state: "scan_point", vertexIndex: 5, expectedMm: [-150, 970, 1050] },
    { id: "occluded", state: "obscured" },
    { id: "absent", state: "scan_point", vertexIndex: 10, expectedMm: [12345, 99, -32] },
    { id: "not-read", state: "unread" },
  ] };
  const hashes = [sha256HexOf(file), sha256HexOf(originalModel), sha256HexOf(JSON.stringify(milestone))];
  const preview = previewFieldCoverage(milestone, plan, coverage, host, file);
  expect(preview).toMatchObject({ observationScope: "selected_targets_only", counts: { targets: 5, matched: 1, unmatched: 1, obscured: 1, unread: 2 },
    rows: [
      { id: "match", state: "matched", measurement: { residualMm: 0, registeredPointMm: [-150, 700, 1050] } },
      { id: "mismatch", state: "unmatched", measurement: { residualMm: 20 } },
      { id: "occluded", state: "obscured" }, { id: "absent", state: "unread" }, { id: "not-read", state: "unread" },
    ] });
  expect(preview.rows.slice(2).every(row => !("measurement" in row))).toBe(true);
  expect(JSON.stringify(preview)).not.toContain("12345");
  expect(previewFieldCoverage(milestone, plan, coverage, host, file)).toEqual(preview);
  const approved = { expectedSha256: preview.sha256, reviewRef: "review-a" };
  expect(confirmFieldCoverage(milestone, plan, coverage, host, file, approved)).toMatchObject({ reviewRef: "review-a", preview });
  expect(() => confirmFieldCoverage(milestone, plan, coverage, host, file, { ...approved, expectedSha256: pose.candidate.sha256 })).toThrow(/review the exact current coverage preview/i);
  expect(() => confirmFieldCoverage(milestone, plan, { ...coverage, targets: coverage.targets.slice(0, 3) }, host, file, approved)).toThrow(/coverage inputs changed/i);
  expect(() => confirmFieldCoverage(milestone, plan, coverage, host, Buffer.concat([file, Buffer.from(" ")]), approved)).toThrow(/original capture digest/);
  const wrongHost = { ...host, bytesFor: () => Buffer.concat([originalModel, Buffer.from(" ")]) };
  expect(() => previewFieldCoverage(milestone, plan, coverage, wrongHost, file)).toThrow(/saved source digest/);
  expect([sha256HexOf(file), sha256HexOf(originalModel), sha256HexOf(JSON.stringify(milestone))]).toEqual(hashes);
});

it("uses actual photo bytes but retains only reviewer-picked pixel residuals, never inferred depth", () => {
  const { milestone, plan } = inputs(photo, photoPlan);
  const pose = prepareFieldCapture(milestone, plan);
  const targets = [
    { id: "match", state: "photo_point", expectedMm: [0, 1000, 0], imagePx: [50, 40] },
    { id: "different", state: "photo_point", expectedMm: [0, 1000, 0], imagePx: [60, 40] },
    { id: "behind", state: "photo_point", expectedMm: [0, -1000, 0], imagePx: [30, 40] },
    { id: "covered", state: "obscured" },
  ];
  const coverage = { expectedPoseSha256: pose.sha256, targets };
  const result = previewFieldCoverage(milestone, plan, coverage, host, photo);
  expect(result.rows).toMatchObject([
    { state: "matched", measurement: { kind: "photo_point", residualPx: 0, imagePx: [50, 40] } },
    { state: "unmatched", measurement: { kind: "photo_point", residualPx: 10 } },
    { state: "unread" }, { state: "obscured" },
  ]);
  expect(JSON.stringify(result)).not.toMatch(/registeredPointMm|residualMm|expectedMm/);
  expect(() => previewFieldCoverage(milestone, plan, { ...coverage, targets: [{ id: "obscured", state: "obscured", expectedMm: [1, 2, 3] }] }, host, photo)).toThrow();
  expect(() => previewFieldCoverage(milestone, plan, { ...coverage, targets: [...targets, { ...targets[0], id: "reused" }] }, host, photo)).toThrow(/distinct reviewer-picked photo pixels/);
  const wrongObservation = prepareFederationMilestone({ ...milestone.plan, observations: [{ ...milestone.plan.observations[0], evidenceRef: "another-photo" }] });
  expect(() => prepareFieldCapture(wrongObservation, plan)).toThrow(/dated observation must pin/);
  expect(() => reviewFieldCoveragePose({ ...model, revision: asRevision(4) }, milestone, plan)).toThrow(/exact saved source revision/);
});
