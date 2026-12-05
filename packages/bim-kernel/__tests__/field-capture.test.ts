/** @jest-environment node */
import { deflateSync } from "node:zlib";
import { confirmFieldCapture, prepareFederationMilestone, prepareFieldCapture, sha256HexOf, type FieldCapturePlan } from "../src";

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
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))), chunk("IEND", Buffer.alloc(0))]);
}

const source = { id: "design", modelId: "sample", revision: 3, contentSha256: "9".repeat(64), discipline: "layout",
  registration: { coordinateSetupId: "grid1", translationMm: [0, 0, 0], rotationDeg: 0 } };
const observedOn = "2026-03-06";
const photo = png(100, 80);
const xyz = new TextEncoder().encode("0 0 0\n1 0 0\n0 2 0\n0 0 3\n");
const ply = new TextEncoder().encode("ply\nformat ascii 1.0\ncomment ordered columns are explicit\nelement vertex 4\nproperty float z\nproperty double x\nproperty float y\nproperty uchar confidence\nend_header\n0 0 0 255\n0 1 0 255\n0 0 2 255\n3 0 0 200\n");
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
      { memberId: "grid-a", date: observedOn, state: "in-progress", evidenceRef: "original-capture", fieldEvidence: {
        subject: { kind: "element", sourceId: source.id, elementId: "wall-a", sourceRevision: source.revision, sourceSha256: source.contentSha256 },
        artifact, locator: { kind: "location", location: "East wall" }, fidelity: "reviewed", completeness: "complete", reviewRef: "field-review-1",
      } },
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
  expect(() => prepareFieldCapture(stale, plan)).toThrow(/current, complete, reviewed/);
  const mirrored = { ...plan, registration: { ...scanPlan, controls: scanPlan.controls.map((p, i) => i === 3 ? { ...p, modelMm: [100, 200, -2_700] } : p) } };
  const falseFit = prepareFieldCapture(milestone, mirrored);
  expect(falseFit.accuracy).toMatchObject({ measuredMaximumMm: 6_000, withinTolerance: false });
  expect(() => confirmFieldCapture(milestone, mirrored, { reviewRef: "bad", expectedSha256: original.sha256 }, xyz)).toThrow(/review the current registration/i);
  expect(() => confirmFieldCapture(milestone, mirrored, { reviewRef: "bad", expectedSha256: falseFit.sha256 }, xyz)).toThrow(/exceed the stated tolerance/);
  const flat = { ...plan, registration: { ...scanPlan, controls: scanPlan.controls.map((p, i) => i === 3 ? { ...p, modelMm: [1_000, 1_000, 300] } : p) } };
  expect(() => prepareFieldCapture(milestone, flat)).toThrow(/outside the plane/);
});
