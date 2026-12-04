/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { prepareFederationMilestone, readFederationSnapshot, sha256HexOf } from "@permitzip/bim-kernel";
import { federatedServiceClearanceExample, inspectFederationSnapshotTexts } from "../src";

const params = { day: "2027-01-20", mode: "coordination", searchMm: 50, linkedGeometry: "pinned-solids" } as const;
const bytes = (text: string) => new TextEncoder().encode(text);

it("measures installed native service bodies against an independently authored rotated and translated linked wall", () => {
  const { milestone, earlier, snapshots } = federatedServiceClearanceExample();
  const before = snapshots.map((row) => row.nativeJson);
  const result = inspectFederationSnapshotTexts(milestone, snapshots, params);
  expect(result).toMatchObject({
    clearanceEstablished: false, milestoneSha256: milestone.sha256, previousMilestoneSha256: earlier.sha256,
    linkedGeometry: "pinned-solids", counts: { pairs: 3, narrow: 2, approximate: 1, missing: 1, approximateBodies: 1 },
  });
  const structure = milestone.plan.sources.find((source) => source.id === "structure")!;
  const services = milestone.plan.sources.find((source) => source.id === "services")!;
  expect(structure.revision).toBe(2);
  expect(services.revision).toBe(4);
  expect(result.sources).toContainEqual(expect.objectContaining({ id: "structure", registration: {
    coordinateSetupId: "clearance-synthetic-structure", translationMm: [6000, 2000, 500], rotationDeg: 90,
  } }));
  expect(result.candidates).toMatchObject([
    {
      method: "native-solids", relation: "overlap", depthMm: 200,
      a: { memberId: "linked-wall", sourceSha256: structure.contentSha256, reviewState: "linked", reviewRef: null,
        modelRevision: structure.revision, elementId: "wall" },
      b: { memberId: "crossing-duct", sourceSha256: services.contentSha256, reviewState: "reviewed", modelRevision: services.revision, elementId: "clash-s1" },
    },
    { method: "native-solids", relation: "distance", gapMm: 40, b: { memberId: "near-duct" } },
    { method: "bounds-only", relation: "possible-proximity", boundsGapMm: 0, b: { memberId: "round-bounds" } },
  ]);
  expect(result.candidates[2]).not.toHaveProperty("depthMm");
  expect(result.coverage).toEqual(expect.arrayContaining([
    expect.objectContaining({ memberId: "linked-wall", coverage: "native-solids" }),
    expect.objectContaining({ memberId: "near-duct", coverage: "native-solids" }),
    expect.objectContaining({ memberId: "missing-wall", coverage: "missing-source", elementVersion: null }),
    expect.objectContaining({ memberId: "round-bounds", coverage: "mesh-bounds" }),
  ]));
  expect(snapshots.map((row) => row.nativeJson)).toEqual(before);
  expect(snapshots.map((row) => readFederationSnapshot(bytes(row.nativeJson)).modelId).sort())
    .toEqual([services.modelId, structure.modelId].sort());
});

it("does not claim clearance without the linked file, or exact linked geometry without the explicit policy", () => {
  const { milestone, snapshots } = federatedServiceClearanceExample();
  const noFile = inspectFederationSnapshotTexts(milestone, snapshots.filter((row) => row.sourceId !== "structure"), params);
  expect(noFile).toMatchObject({ clearanceEstablished: false, candidates: [], counts: { missing: 2 } });
  const bounds = inspectFederationSnapshotTexts(milestone, snapshots, { ...params, linkedGeometry: "bounds" });
  expect(bounds.counts).toMatchObject({ narrow: 0, approximate: 3 });
  expect(bounds.candidates.map((pair) => pair.method)).toEqual(["bounds-only", "bounds-only", "bounds-only"]);
});

it("validates the transform and immutable pin rather than the filename, review state, or unregistered coordinates", () => {
  const { milestone, snapshots } = federatedServiceClearanceExample();
  const changed = prepareFederationMilestone({ ...milestone.plan, sources: milestone.plan.sources.map((row) => row.id !== "structure" ? row :
    { ...row, registration: { ...row.registration, rotationDeg: 0 } }) });
  expect(inspectFederationSnapshotTexts(changed, snapshots, params)).toMatchObject({ clearanceEstablished: false, candidates: [] });
  const upstairs = prepareFederationMilestone({ ...milestone.plan, sources: milestone.plan.sources.map((row) => row.id !== "structure" ? row :
    { ...row, registration: { ...row.registration, translationMm: [6000, 2000, 3200] } }) });
  expect(inspectFederationSnapshotTexts(upstairs, snapshots, params)).toMatchObject({ clearanceEstablished: false, candidates: [] });
  const source = snapshots.find((row) => row.sourceId === "structure")!;
  expect(sha256HexOf(bytes(source.nativeJson))).toBe(milestone.plan.sources.find((row) => row.id === "structure")!.contentSha256);
  const tampered = [...snapshots.filter((row) => row.sourceId !== "structure"), { ...source, nativeJson: source.nativeJson + "\n" }];
  expect(() => inspectFederationSnapshotTexts(milestone, tampered, params)).toThrow(/saved source digest/);
});
