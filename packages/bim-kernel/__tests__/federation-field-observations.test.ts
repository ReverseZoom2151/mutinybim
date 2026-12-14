import { appendFederationFieldObservations, canonicalize, federationAt, prepareFederationMilestone, readFederationMilestone, sha256HexOf, verifyFederationArtifactBytes,
  type FederationFieldEvidence, type FederationPlan } from "../src";

const bytes = new TextEncoder().encode("Synthetic installation field note.");
const proof = verifyFederationArtifactBytes([bytes]);
const field: FederationFieldEvidence = {
  subject: { kind: "zone", sourceId: "arch", elementId: "zone-west", sourceRevision: 7, sourceSha256: "a".repeat(64) },
  artifact: { id: "sample-field-book", revision: "record-1", sha256: sha256HexOf(bytes) },
  locator: { kind: "page", page: 2, location: "West zone field note" },
  completeness: "complete", fidelity: "reviewed", reviewRef: "synthetic-review-2",
};
const observation = { memberId: "west", date: "2027-01-08", state: "in-progress", evidenceRef: "sample-note-2", fieldEvidence: field } as const;
const plan: FederationPlan = {
  projectId: "synthetic-cad", frameId: "grid", milestoneId: "baseline", reviewedOn: "2027-01-06",
  sources: [{ id: "arch", modelId: "sample", revision: 7, contentSha256: "a".repeat(64), discipline: "Architecture",
    registration: { coordinateSetupId: "same-grid", translationMm: [0, 0, 0], rotationDeg: 0 } }],
  members: [
    { id: "west", sourceId: "arch", elementId: "zone-west", targetKind: "zone", state: "provisional" },
    { id: "east", sourceId: "arch", elementId: "wall-east", targetKind: "element", state: "linked" },
  ],
  activities: [{ id: "installation", title: "Installation", memberIds: ["west", "east"], start: "2027-01-01", finish: "2027-01-03" }],
  observations: [],
};
const previous = prepareFederationMilestone(plan);
const append = (rows: readonly unknown[]) => appendFederationFieldObservations(previous, {
  milestoneId: "field-review", reviewedOn: "2027-01-15", observations: rows,
});

test("appends an exact field claim to a child receipt without changing planned dates or the parent", () => {
  const before = canonicalize(previous);
  const next = append([observation]);
  expect(next.previousSha256).toBe(previous.sha256);
  expect(next.plan.activities).toEqual(previous.plan.activities);
  expect(canonicalize(previous)).toBe(before);
  expect(next.plan.observations[0]!.fieldEvidence?.locator).toEqual(field.locator);
  expect(federationAt(next, "2027-01-07", proof)[0]).toMatchObject({ planned: "planned-complete", observed: "not-observed", evidenceStatus: "no-observation" });
  expect(federationAt(next, "2027-01-15", proof)).toMatchObject([
    { planned: "planned-complete", observed: "in-progress", evidenceStatus: "verified", evidence: { date: "2027-01-08", fieldEvidence: field } },
    { planned: "planned-complete", observed: "not-observed", evidenceStatus: "no-observation" },
  ]);
});

test("a reviewer citation, a digest string alone and the wrong bytes all leave progress unknown", () => {
  const saved = append([observation]);
  for (const artifactIndex of [undefined, { digests: [field.artifact.sha256] }, verifyFederationArtifactBytes([new Uint8Array([0x41])])]) {
    expect(federationAt(saved, "2027-01-15", artifactIndex)[0]).toMatchObject({ observed: "not-observed", evidenceStatus: "artifact-not-loaded" });
  }
  expect(() => verifyFederationArtifactBytes([new Uint8Array()])).toThrow("non-empty");
});

test("incomplete, provisional and stale evidence is explicit even when bytes match", () => {
  for (const [evidence, reason] of [[{ ...field, locator: undefined }, "missing-location"], [{ ...field, completeness: "incomplete" }, "incomplete-artifact"],
    [{ ...field, fidelity: "provisional" }, "unreviewed-artifact"], [{ ...field, subject: { ...field.subject, sourceRevision: 6 } }, "stale-source"]] as const) {
    const saved = append([{ ...observation, fieldEvidence: evidence }]);
    expect(federationAt(saved, "2027-01-15", proof)[0]).toMatchObject({ observed: "not-observed", evidenceStatus: reason });
  }
});

test("takes the latest dated evidence without promoting a new unverified claim or undoing an older historical view", () => {
  const saved = append([observation, { ...observation, date: "2027-01-12", state: "complete", fieldEvidence: { ...field, completeness: "incomplete" } }]);
  expect(federationAt(saved, "2027-01-11", proof)[0]).toMatchObject({ observed: "in-progress", evidenceStatus: "verified" });
  expect(federationAt(saved, "2027-01-12", proof)[0]).toMatchObject({ observed: "not-observed", evidenceStatus: "incomplete-artifact", evidence: { date: "2027-01-12" } });
});

test("reads old receipts at their original digest but does not let a bare reference assert progress", () => {
  const baseline = { ...plan, reviewedOn: "2027-01-15", observations: [{ memberId: "west", date: "2027-01-06", state: "complete" as const, evidenceRef: "old-field-label" }] };
  const body = { format: "mutiny-federation-milestone/v1", plan: baseline, previousSha256: null };
  const receipt = readFederationMilestone({ ...body, sha256: sha256HexOf(canonicalize(body)) });
  expect(federationAt(receipt, "2027-01-15", proof)[0]).toMatchObject({ observed: "not-observed", evidenceStatus: "legacy-reference-only", evidence: { evidenceRef: "old-field-label" } });
});

test("refuses mismatched targets, repeated rows and different bytes asserted for the same artifact revision", () => {
  expect(() => append([{ ...observation, fieldEvidence: { ...field, subject: { ...field.subject, elementId: "zone-east" } } }])).toThrow("stable member");
  expect(() => append([observation, observation])).toThrow("entered twice");
  expect(() => append([observation, { ...observation, date: "2027-01-09", fieldEvidence: { ...field, artifact: { ...field.artifact, sha256: "b".repeat(64) } } }])).toThrow("different bytes for the same revision");
  expect(() => append([{ ...observation, fieldEvidence: { ...field, reviewRef: undefined } }])).toThrow("explicit review reference");
});
