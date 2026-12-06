/** @jest-environment node */
import { createHash } from "node:crypto";
import { asElementId, asRevision, DEFAULT_SETTINGS, reviewOwnerSurveyIntake, reviewOwnerSurveyIntakeWithSource, type BimElement, type ModelState, type OwnerSurveyIntake } from "../src";

const id = asElementId;
const base = { version: 1, authoredRev: {} } as const;
const part: Extract<BimElement, { kind: "part" }> = {
  ...base, id: id("headwall"), kind: "part", position: { x: 2_000, y: 1_000 }, levelId: id("ground"), typeId: id("headwall-type"),
  rotationDeg: 0, offsetMm: 500, mark: "HW-01", values: {},
};
const site: Extract<BimElement, { kind: "site" }> = { ...base, id: id("site"), kind: "site", basePoint: { x: 0, y: 0, z: 0 },
  basePointShared: { eastWest: 100_000, northSouth: 200_000, elevation: 10_000 }, surveyPoint: { x: 0, y: 0, z: 0 }, trueNorthDeg: 90,
  crs: { crsCode: "LOCAL:1001", horizontalDatum: "Grid A", verticalDatum: "Local height A", linearUnit: "m",
    benchmarks: [{ id: "bm-01", name: "Published synthetic control", eastingMm: 1200 / 3937 * 1_000_000_000, northingMm: 0, elevationMm: 10_000 }] } };
const level: Extract<BimElement, { kind: "level" }> = { ...base, id: id("ground"), kind: "level", name: "Site", elevationMm: 2_000 };
const model: ModelState = { modelId: "owner-synthetic", revision: asRevision(14), elements: { site, ground: level, headwall: part }, settings: DEFAULT_SETTINGS, connections: [] };
const source = { id: "survey-dxf", revision: "r2", digest: "sha512:" + "a1".repeat(64) };
const intent = { purpose: "owner-feasibility-review", audience: "owner" } as const;
const input: OwnerSurveyIntake = {
  format: "mutiny-owner-survey-intake-v1", ...intent, source,
  supersedes: { ...source, revision: "r1", digest: "sha512:" + "b2".repeat(64) },
  horizontal: { crs: "LOCAL:1001", datum: "Grid A", unit: "m" }, vertical: { datum: "Local height A", unit: "m" },
  tolerancesMm: { horizontal: 5, vertical: 3 },
  controls: [{ target: { kind: "part-insertion", id: "headwall" }, easting: 99, northing: 202, elevation: 12.5 }],
};

test("the rotated saved headwall datum checks exactly without claiming owner consent or review", () => {
  const before = JSON.stringify(model);
  const review = reviewOwnerSurveyIntake(model, input);
  expect(review).toMatchObject({
    source, purpose: "owner-feasibility-review", audience: "owner", standing: "review_gaps", sourceCheck: "declared_only", grantsAccess: false,
    coordinateBasis: { horizontal: "matches", vertical: "matches" },
    controls: [{ target: { kind: "part-insertion", id: "headwall" }, horizontal: { standing: "matched", residualMm: 0 }, vertical: { standing: "matched", residualMm: 0 } }],
    gaps: ["owner_consent_unresolved", "survey_review_unresolved", "engineering_review_unresolved"],
  });
  expect(JSON.stringify(model)).toBe(before);
});

test("horizontal US survey foot is not international foot, and vertical metres are independently retained", () => {
  const control = { target: { kind: "benchmark", id: "bm-01" }, easting: 1_000_000, northing: 0, elevation: 10 } as const;
  const survey = reviewOwnerSurveyIntake(model, { ...input, horizontal: { ...input.horizontal!, unit: "ftUS" }, controls: [control] });
  expect(survey.controls[0]).toMatchObject({ horizontal: { standing: "matched" }, vertical: { standing: "matched", residualMm: 0 } });
  expect(survey.controls[0]!.horizontal.residualMm).toBeLessThan(0.001);
  const international = reviewOwnerSurveyIntake(model, { ...input, horizontal: { ...input.horizontal!, unit: "ft" }, controls: [control] });
  expect(international.controls[0]).toMatchObject({ horizontal: { standing: "outside_tolerance" }, vertical: { standing: "matched" } });
  expect(international.controls[0]!.horizontal.residualMm).toBeCloseTo(609.6, 2);
});

test("an unresolved vertical datum cannot be inferred from coincident numbers or block a valid horizontal match", () => {
  const review = reviewOwnerSurveyIntake(model, { ...input, vertical: { datum: "Other datum", unit: "m" } });
  expect(review.coordinateBasis).toMatchObject({ horizontal: "matches", vertical: "does_not_match" });
  expect(review.controls[0]).toMatchObject({ horizontal: { standing: "matched", residualMm: 0 }, vertical: { standing: "basis_unresolved", residualMm: null } });
  const previewOnly = { ...model, elements: { ...model.elements, headwall: { ...part, planned: { levelHint: id("ground") } } } };
  expect(reviewOwnerSurveyIntake(previewOnly, input).controls[0]).toMatchObject({ horizontal: { standing: "control_unavailable" }, vertical: { standing: "control_unavailable" } });
  const unresolvedGrid = { ...model, elements: { ...model.elements, site: { ...site, crs: { ...site.crs!, gridScaleFactor: 0.99995 } } } };
  expect(reviewOwnerSurveyIntake(unresolvedGrid, input).controls[0]?.horizontal.standing).toBe("control_unavailable");
});

test("owner and discipline reviews bind exact source purpose, recipient and coordinates without creating access", () => {
  const initial = reviewOwnerSurveyIntake(model, input);
  const consent = { ...intent, state: "consent-recorded", reference: "owner-written-record", source } as const;
  const reviewed: OwnerSurveyIntake = { ...input, ownerRecord: consent, observations: [
    { role: "survey", state: "reviewed", reference: "field-notes-internal", basis: initial.reviewBasis },
    { role: "engineering", state: "observed", reference: "engineering-note-internal", basis: initial.reviewBasis },
  ] };
  expect(reviewOwnerSurveyIntake(model, reviewed)).toMatchObject({
    ownerStanding: "declared_for_this_handoff", standing: "review_gaps", gaps: ["engineering_review_unresolved"],
    reviewers: [{ role: "survey", standing: "reviewed" }, { role: "engineering", standing: "observed" }],
  });
  const both = { ...reviewed, observations: reviewed.observations!.map((item) => ({ ...item, state: "reviewed" as const })) };
  const accepted = reviewOwnerSurveyIntake({ ...model, revision: asRevision(15) }, both);
  expect(accepted).toMatchObject({ standing: "disclosed_review_complete", grantsAccess: false, sourceCheck: "declared_only", gaps: [] });
  expect(JSON.stringify(accepted)).not.toMatch(/field-notes-internal|engineering-note-internal|owner-written-record/);
  const wrongAudience = reviewOwnerSurveyIntake(model, { ...both, audience: "design-team" });
  expect(wrongAudience).toMatchObject({ ownerStanding: "not_for_this_handoff", reviewers: [{ standing: "stale" }, { standing: "stale" }] });
  const revised = reviewOwnerSurveyIntake(model, { ...both, source: { ...source, revision: "r3" } });
  expect(revised).toMatchObject({ ownerStanding: "not_for_this_handoff", reviewers: [{ standing: "stale" }, { standing: "stale" }] });
  const moved = reviewOwnerSurveyIntake({ ...model, elements: { ...model.elements, headwall: { ...part, offsetMm: 510 } } }, both);
  expect(moved).toMatchObject({ ownerStanding: "declared_for_this_handoff", reviewers: [{ standing: "stale" }, { standing: "stale" }],
    controls: [{ horizontal: { standing: "matched" }, vertical: { standing: "outside_tolerance", residualMm: 10 } }] });
});

test("the trusted host independently reopens one exact source version and cannot mask a revised or inaccessible file", async () => {
  const original = Buffer.from("Synthetic DXF evidence, original");
  const pin = { ...source, digest: "sha512:" + createHash("sha512").update(original).digest("hex") };
  const ticket = { ...input, source: pin };
  const { reviewBasis } = reviewOwnerSurveyIntake(model, ticket);
  const reviewed: OwnerSurveyIntake = { ...ticket, ownerRecord: { ...intent, state: "consent-recorded", reference: "receipt", source: pin }, observations: [
    { role: "survey", state: "reviewed", reference: "survey-receipt", basis: reviewBasis },
    { role: "engineering", state: "reviewed", reference: "design-receipt", basis: reviewBasis },
  ] };
  const reopen = jest.fn(async () => original);
  expect(await reviewOwnerSurveyIntakeWithSource(model, reviewed, { reopen })).toMatchObject({
    exactSource: "matched", standing: "review_material_ready", grantsAccess: false,
  });
  expect(reopen).toHaveBeenCalledWith(model.modelId, pin);
  expect(await reviewOwnerSurveyIntakeWithSource(model, reviewed, { reopen: async () => Buffer.from("revised") })).toMatchObject({
    exactSource: "wrong_bytes", standing: "review_gaps", grantsAccess: false,
  });
  expect(await reviewOwnerSurveyIntakeWithSource(model, reviewed, { reopen: async () => { throw new Error("Restricted locator"); } })).toMatchObject({
    exactSource: "source_unavailable", standing: "review_gaps", grantsAccess: false,
  });
});
