// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import type { reopenSyntheticOperationsArchive } from "../operations-snapshot/showcase-basis.mjs";

type Archive = ReturnType<typeof reopenSyntheticOperationsArchive>;
export interface DeclaredReview {
  readonly modelPin: string;
  readonly baselinePin: string;
  readonly optionPin: string;
  readonly role: "synthetic_facilities_reviewer";
  readonly localReviewerLabel: string;
  readonly privateContext: string;
}

export function createFacilitiesReviewViews(archive: Archive, review?: DeclaredReview) {
  const { basis, diff } = archive;
  if (review) {
    assert.equal(review.modelPin, basis.model.digest, "Review belongs to another model basis");
    assert.equal(review.baselinePin, diff.baseline.digest, "Review belongs to another baseline");
    assert.equal(review.optionPin, diff.scenario.digest, "Review belongs to another scenario");
    assert.equal(review.role, "synthetic_facilities_reviewer", "Unrecognized review role");
    assert.ok(review.localReviewerLabel.trim().length > 0, "Review label missing");
  }
  // Build an explicit publication-candidate projection. No spread of review
  // input, background notes, reviewer names, asset properties or model payload.
  const shareable = {
    kind: "synthetic_facilities_discussion_candidate",
    model: { id: basis.model.id, revision: basis.model.revision, digest: basis.model.digest },
    scenario: { baselineId: diff.baseline.id, baselinePin: diff.baseline.digest, optionId: diff.scenario.id, optionPin: diff.scenario.digest },
    review: { standing: review ? "declared_readback" : "not_recorded", role: review ? "Synthetic facilities reviewer" : null, verified: false },
    declaredBasisPreserved: { drawingCount: basis.drawings.length, authoredDesignDayCount: basis.weather.designDayIds.length, occupancy: true },
    clock: { kind: diff.clock, utcOffsetMinutes: diff.utcOffsetMinutes },
    tradeoffs: diff.results.map((row) => ({
      spaceId: row.spaceId, baselineNormalMinutes: row.baselineNormalMinutes, optionNormalMinutes: row.scenarioNormalMinutes,
      normalMinutesAdded: row.addedNormalMinutes, normalMinutesRemoved: row.removedNormalMinutes,
      netNormalMinutes: row.scenarioNormalMinutes - row.baselineNormalMinutes,
    })),
    unresolved: ["No accepted operating commitment", "No dynamic energy or comfort evidence", "No confirmed occupancy or control feedback"],
    standing: "discussion_only",
    published: false,
    approved: false,
  } as const;

  const local = {
    ...shareable,
    kind: "synthetic_facilities_local_review",
    review: {
      ...shareable.review,
      declaredReviewerLabel: review?.localReviewerLabel ?? null,
      localContextExists: !!review?.privateContext,
    },
    pinnedDrawings: basis.drawings,
    siteDesignDays: basis.weather.designDayIds,
    changedIntervals: diff.results.map(({ spaceId, changed }) => ({ spaceId, changed })),
  } as const;
  return { local, shareable };
}

export function renderFacilitiesBrief(brief: ReturnType<typeof createFacilitiesReviewViews>["shareable"]): string {
  return [
    "# Synthetic facilities briefing",
    "",
    "Discussion draft. Not approved or published.",
    "",
    `Pinned model \`${brief.model.id}\` revision ${brief.model.revision}.`,
    "",
    `Baseline \`${brief.scenario.baselineId}\` (\`${brief.scenario.baselinePin}\`)`,
    "",
    `Option \`${brief.scenario.optionId}\` (\`${brief.scenario.optionPin}\`)`,
    "",
    brief.review.role
      ? "Synthetic facilities reviewer declared a readback. Identity and approval were not verified."
      : "No reviewer is recorded.",
    "",
    `The baseline and option retain ${brief.declaredBasisPreserved.drawingCount} exact plans, ${brief.declaredBasisPreserved.authoredDesignDayCount} authored design days and the same declared occupancy basis.`,
    "",
    `Reference-day clock is local standard time at UTC offset ${brief.clock.utcOffsetMinutes} minutes.`,
    "",
    "| Space | Baseline | Option | Added | Removed | Net |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...brief.tradeoffs.map((r) =>
      `| ${r.spaceId} | ${r.baselineNormalMinutes} min | ${r.optionNormalMinutes} min | ${r.normalMinutesAdded} min | ${r.normalMinutesRemoved} min | ${r.netNormalMinutes} min |`),
    "",
    "Minutes are labelled normal mode. They are not occupancy, energy, comfort or savings.",
    "",
    "Still unresolved",
    "",
    ...brief.unresolved.map((line) => `- ${line}`),
    "",
  ].join("\n");
}
