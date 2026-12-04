/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { prepareFederationMilestone } from "@permitzip/bim-kernel";
import { federationInspectionExample, inspectFederationSnapshotTexts } from "../src";

const current = { day: "2027-01-20", mode: "coordination", searchMm: 50 } as const;
it("measures shifted bodies with exact source evidence but distinguishes linked bounds and absent geometry", () => {
  const fixture = federationInspectionExample();
  const untouched = JSON.stringify(fixture);
  const result = inspectFederationSnapshotTexts(fixture.milestone, fixture.snapshots, current);
  expect(result).toMatchObject({ clearanceEstablished: false, state: "candidates_only", frameId: "sample-grid-mm",
    counts: { pairs: 3, narrow: 2, approximate: 1, missing: 2 },
    candidates: [
      { method: "native-solids", relation: "overlap", depthMm: 80, boundsLocatorMm: { x: 500, y: 60, z: 500 },
        a: { memberId: "arch-wall", sourceSha256: fixture.milestone.plan.sources[0]!.contentSha256,
          modelId: "inspection-sample-architecture", reviewState: "reviewed", reviewRef: "sample-layout-review" },
        b: { memberId: "equipment-overlap", coordinateSetupId: "sample-setup-equipment", reviewState: "provisional", elementId: "unit-overlap" } },
      { method: "native-solids", relation: "distance", gapMm: 20 },
      { method: "bounds-only", relation: "possible-proximity", boundsGapMm: 0, b: { reviewState: "linked" } },
    ],
  });
  expect(result.candidates[2]).not.toHaveProperty("depthMm");
  expect(result.coverage).toEqual(expect.arrayContaining([
    expect.objectContaining({ memberId: "arch-plan", coverage: "reference-only", underlay: {levelId:"ground",format:"pdf",ref:"floor-plan-rev03",page:1,calibrated:true,hidden:false} }),
    expect.objectContaining({ memberId: "structure-missing", coverage: "missing-source", elementVersion: null }),
  ]));
  expect(JSON.stringify(fixture)).toBe(untouched);
});

it("scopes dates, observations, and disciplines without promoting a plan or absent input into clearance", () => {
  const fixture = federationInspectionExample();
  expect(fixture.milestone.previousSha256).toBe(fixture.earlier.sha256);
  const earlier = inspectFederationSnapshotTexts(fixture.earlier, fixture.snapshots, { ...current, day: "2027-01-13", mode: "planned" });
  const planned = inspectFederationSnapshotTexts(fixture.milestone, fixture.snapshots, { ...current, day: "2027-01-13", mode: "planned" });
  expect(earlier.coverage.map(({memberId,coverage}) => [memberId,coverage])).toEqual(planned.coverage.filter((row) => row.coverage !== "excluded").map(({memberId,coverage}) => [memberId,coverage]));
  expect(planned.coverage.find((row) => row.memberId === "equipment-linked")).toMatchObject({ coverage: "excluded", observed: "not-observed" });
  expect(planned.counts.candidates).toBe(2);
  expect(inspectFederationSnapshotTexts(fixture.milestone, fixture.snapshots, { ...current, mode: "observed" })).toMatchObject({
    counts: {pairs: 0, candidates: 0, excluded: 5}, clearanceEstablished: false,
  });
  expect(inspectFederationSnapshotTexts(fixture.milestone, fixture.snapshots, { ...current, disciplines: ["Architecture"] })).toMatchObject({
    counts: {pairs: 0, missing: 1, excluded: 4}, clearanceEstablished: false,
  });
  const noShift = prepareFederationMilestone({ ...fixture.milestone.plan, sources: fixture.milestone.plan.sources.map((row) =>
    row.id === "equipment" ? { ...row, registration: { ...row.registration, translationMm: [0,0,0] } } : row) });
  const unshifted = inspectFederationSnapshotTexts(noShift, fixture.snapshots, current);
  expect(unshifted.candidates.some((pair) => pair.relation === "overlap")).toBe(false);
  expect(unshifted.candidates).toEqual(expect.arrayContaining([expect.objectContaining({ relation: "distance", gapMm: 0 })]));
});

it("refuses substituted source bytes and an invalid geometric search range", () => {
  const fixture = federationInspectionExample();
  const substitute = fixture.snapshots.map((row) => ({ ...row, nativeJson: row.nativeJson + " " }));
  expect(() => inspectFederationSnapshotTexts(fixture.milestone, substitute, current)).toThrow(/same|match.*digest/);
  expect(() => inspectFederationSnapshotTexts(fixture.milestone, fixture.snapshots, { ...current, searchMm: 1001 })).toThrow(/1,000 mm/);
});
