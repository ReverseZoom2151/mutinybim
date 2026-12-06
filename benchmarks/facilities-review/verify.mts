// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { sha512 } from "../operations-snapshot/scenario.mjs";
import { reopenSyntheticOperationsArchive } from "../operations-snapshot/showcase-basis.mjs";
import { createFacilitiesReviewViews, renderFacilitiesBrief, type DeclaredReview } from "./review.mjs";

const [source, baselinePin, optionPin, destination] = process.argv.slice(2);
if (!source || !baselinePin || !optionPin || !destination) {
  throw new Error("Usage: verify.mts VERIFIED_OPS01_DIR BASELINE_SHA512 OPTION_SHA512 NEW_OUTPUT_DIR");
}
const archive = reopenSyntheticOperationsArchive(source, baselinePin, optionPin);
const review = {
  modelPin: archive.basis.model.digest, baselinePin, optionPin, role: "synthetic_facilities_reviewer",
  localReviewerLabel: "Synthetic checkpoint reviewer (local-only demo label)",
  privateContext: "SYNTHETIC-PRIVATE-DO-NOT-CIRCULATE",
  ignoredExtension: "SYNTHETIC-UNKNOWN-PRIVATE-FIELD",
} as const satisfies DeclaredReview & { ignoredExtension: string; };
const { local, shareable } = createFacilitiesReviewViews(archive, review);
const brief = renderFacilitiesBrief(shareable);
assert.deepEqual(shareable.tradeoffs.map((t) => t.netNormalMinutes), [-30, -120]);
assert.equal(shareable.review.standing, "declared_readback");
assert.equal(shareable.review.verified, false);
assert.equal(shareable.published, false);
assert.equal(shareable.approved, false);
assert.equal(local.review.declaredReviewerLabel, review.localReviewerLabel);
assert.equal(local.review.localContextExists, true);
const publicText = JSON.stringify(shareable) + brief;
for (const token of [review.localReviewerLabel, review.privateContext, review.ignoredExtension, "localContextExists", "changedIntervals"]) {
  assert.ok(!publicText.includes(token), `Local-only material entered the shareable briefing: ${token}`);
}
assert.ok(!JSON.stringify(local).includes(review.privateContext), "Raw private discussion must not be written");
assert.match(brief, /Identity and approval were not verified/);
assert.match(renderFacilitiesBrief(createFacilitiesReviewViews(archive).shareable), /No reviewer is recorded/);
assert.throws(() => createFacilitiesReviewViews(archive, { ...review, modelPin: sha512("unrelated fixture") }), /another model basis/);
assert.throws(() => createFacilitiesReviewViews(archive, { ...review, baselinePin: optionPin }), /another baseline/);
assert.throws(() => createFacilitiesReviewViews(archive, { ...review, optionPin: baselinePin }), /another scenario/);

mkdirSync(destination);
const write = (name: string, value: string) => writeFileSync(join(destination, name), value, { flag: "wx" });
write("review-local.json", JSON.stringify(local, null, 2) + "\n");
write("review-brief.json", JSON.stringify(shareable, null, 2) + "\n");
write("review-brief.md", brief);
assert.equal(readFileSync(join(destination, "review-brief.md"), "utf8"), brief);
console.log(JSON.stringify({ revision: archive.basis.model.revision, shareable: shareable.standing,
  changes: shareable.tradeoffs.map((r) => [r.spaceId, r.netNormalMinutes]), published: false, approved: false }, null, 2));
