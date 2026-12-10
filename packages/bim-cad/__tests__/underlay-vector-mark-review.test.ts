/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asElementId, asRevision, DEFAULT_SETTINGS, sha256HexOf, reviewUnderlayVectorMarks,
  type DrawingUnderlay, type ModelState, type UnderlayVectorData, type UnderlayVectorMarkReviewSpec, type UnderlayVectorSegment } from "@permitzip/bim-kernel";
import { showcaseVectorMarksPdf, SHOWCASE_VECTOR_MARK_DIGEST, SHOWCASE_VECTOR_MARK_SEGMENTS } from "../../bim-first-party/src/seed/showcase-underlay-marks";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const vectors: UnderlayVectorData = {
  layers: [{ name: "PDF" }], segments: SHOWCASE_VECTOR_MARK_SEGMENTS, bounds: { minX: 20, minY: 20, maxX: 360, maxY: 180 },
};
const underlay: DrawingUnderlay = { id: asElementId("marks"), version: 1, authoredRev: {}, kind: "drawing_underlay", levelId: asElementId("level"),
  source: { format: "pdf", page: 1, name: "Synthetic controls", provider: "test", ref: "marks.pdf", sourceFileDigest: SHOWCASE_VECTOR_MARK_DIGEST },
  vectors };
const model: ModelState = { modelId: "evidence", revision: asRevision(2), elements: { marks: underlay }, settings: DEFAULT_SETTINGS, connections: [] };
const scope = { underlayId: "marks", verifiedOriginalDigest: SHOWCASE_VECTOR_MARK_DIGEST, exemplar: [1, 2, 3] };
const review = (candidate: readonly number[], input: Partial<UnderlayVectorMarkReviewSpec> = {}, saved = model) =>
  reviewUnderlayVectorMarks(saved, { ...scope, candidate, ...input });
const changed = (row: DrawingUnderlay) => ({ ...model, elements: { marks: row } });

test("opens actual PDF bytes and preserves exact and right-angle controls without counting symbols", async () => {
  const bytes = new TextEncoder().encode(showcaseVectorMarksPdf());
  expect("sha256:" + sha256HexOf(bytes)).toBe(SHOWCASE_VECTOR_MARK_DIGEST);
  // Use native ESM for PDF.js, independent of Jest's CommonJS transform and startup environment.
  const worker = [
    'import { parseVectorPdf } from "./packages/bim-cad/src/read-pdf.ts";',
    'import { showcaseVectorMarksPdf } from "./packages/bim-first-party/src/seed/showcase-underlay-marks.ts";',
    'const read = await parseVectorPdf(new TextEncoder().encode(showcaseVectorMarksPdf()), {page:1});',
    'console.log(JSON.stringify(read.vectors));',
  ].join("\n");
  const imported = execFileSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", worker],
    { cwd: resolve(__dirname, "../../.."), encoding: "utf8", timeout: 45_000, windowsHide: true });
  const extracted = JSON.parse(imported.trim().split("\n").at(-1)!) as UnderlayVectorData;
  expect(extracted.segments).toEqual(SHOWCASE_VECTOR_MARK_SEGMENTS);
  const saved = changed({ ...underlay, vectors: extracted });
  expect(review([4, 5, 6], {}, saved)).toMatchObject({ classification: "exact", eligibleForReview: true, source: { page: 1 } });
  expect(review([6, 5, 4], {}, saved)).toMatchObject({ classification: "exact", eligibleForReview: true });
  expect(review([13, 14, 15], {}, saved)).toMatchObject({ classification: "quarter_turn", eligibleForReview: false });
  expect(review([13, 14, 15], { allowQuarterTurns: true }, saved)).toMatchObject({ classification: "quarter_turn", eligibleForReview: true,
    orientations: [{ quarterTurnDeg: 90, scale: 1, mirrored: false }] });
  expect(review([16, 17, 18], {}, saved)).toMatchObject({ classification: "no_match", eligibleForReview: false });
  expect(underlay.referenceMeasurements).toBeUndefined();
}, 60_000);

test("nonrigid review is specific to the exact source, revision and chosen segments", () => {
  const scaled = review([7, 8, 9]);
  const mirrored = review([10, 11, 12]);
  if (!("basisDigest" in scaled) || !("basisDigest" in mirrored)) throw new Error("Missing exact geometry");
  expect(scaled).toMatchObject({ classification: "scaled", eligibleForReview: false, orientations: [{ scale: 1.5, mirrored: false }] });
  expect(mirrored).toMatchObject({ classification: "mirrored", eligibleForReview: false, orientations: [{ scale: 1, mirrored: true }] });
  const enableScale = { basisDigest: scaled.basisDigest, allow: ["uniform_scale"] as const };
  expect(review([7, 8, 9], { review: enableScale }).eligibleForReview).toBe(true);
  expect(review([10, 11, 12], { review: enableScale }).eligibleForReview).toBe(false);
  expect(review([9, 8, 7], { review: enableScale }).eligibleForReview).toBe(false);
  expect(review([7, 8, 9], { review: enableScale }, { ...model, revision: asRevision(3) }).eligibleForReview).toBe(false);
  expect(review([7, 8, 9], { review: enableScale }, changed({ ...underlay, source: { ...underlay.source, page: 2 } })).eligibleForReview).toBe(false);
  expect(review([10, 11, 12], { review: { basisDigest: mirrored.basisDigest, allow: ["mirror"] } }).eligibleForReview).toBe(true);
  expect(review([7, 8, 9], { review: enableScale, verifiedOriginalDigest: "sha256:" + "f".repeat(64) })).toMatchObject({ classification: "unverified_source" });
});

function changedMark(scale: number, mirror: boolean) {
  const example = vectors.segments.slice(0, 3);
  const mapped = example.map(([x, y, x2, y2, layer]) =>
    [500 + x * scale * (mirror ? -1 : 1), y * scale, 500 + x2 * scale * (mirror ? -1 : 1), y2 * scale, layer] as const);
  return changed({ ...underlay, vectors: { ...vectors, segments: [...example, ...mapped] } });
}
test("a compound transform needs both permissions and cannot exceed its bounded scale", () => {
  const combo = changedMark(1.5, true);
  const mixed = review([4, 5, 6], {}, combo);
  if (!("basisDigest" in mixed)) throw new Error("Missing exact reflected and scaled evidence");
  expect(mixed).toMatchObject({ classification: "scaled_mirror", eligibleForReview: false });
  expect(review([4, 5, 6], { review: { basisDigest: mixed.basisDigest, allow: ["mirror"] } }, combo).eligibleForReview).toBe(false);
  expect(review([4, 5, 6], { review: { basisDigest: mixed.basisDigest, allow: ["mirror", "uniform_scale"] } }, combo).eligibleForReview).toBe(true);
  const large = changedMark(3, false);
  const scaled = review([4, 5, 6], {}, large);
  if (!("basisDigest" in scaled)) throw new Error("Missing out-of-range evidence");
  expect(review([4, 5, 6], { review: { basisDigest: scaled.basisDigest, allow: ["uniform_scale"] } }, large))
    .toMatchObject({ classification: "scaled", eligibleForReview: false, reason: expect.stringMatching(/outside/) });
});

test("opaque PDF, images, preview-only digest, noncontiguous and reflowed marks are never matches", () => {
  const noVectors = changed({ ...underlay, vectors: undefined });
  expect(review([4, 5, 6], {}, noVectors)).toMatchObject({ classification: "vector_unavailable", eligibleForReview: false });
  const image = changed({ ...underlay, source: { ...underlay.source, format: "image" } });
  expect(review([4, 5, 6], {}, image)).toMatchObject({ classification: "raster", eligibleForReview: false });
  const previewOnly = changed({ ...underlay, source: { ...underlay.source, sourceFileDigest: undefined, sourceDigest: SHOWCASE_VECTOR_MARK_DIGEST } });
  expect(review([4, 5, 6], {}, previewOnly)).toMatchObject({ classification: "unverified_source", eligibleForReview: false });
  expect(review([4, 6, 5])).toMatchObject({ classification: "ambiguous", eligibleForReview: false });
  expect(review([2, 3])).toMatchObject({ classification: "ambiguous", eligibleForReview: false });
  const split: UnderlayVectorSegment[] = [[120, 40, 130, 40, 0], [130, 40, 140, 40, 0], ...vectors.segments.slice(4, 6)];
  expect(review([4, 5, 6, 7], {}, changed({ ...underlay, vectors: { ...vectors, segments: [...vectors.segments.slice(0, 3), ...split] } })))
    .toMatchObject({ classification: "no_match", eligibleForReview: false });
});
