/** @jest-environment node */
import { generateKeyPairSync, sign, verify } from "node:crypto";
import { buildDeliverableMatrix, buildReviewAssignments, canonicalBytes, reviewAssignmentDigest,
  type DeliverableTemplate, type ReviewAssignment, type ReviewAssignmentEvidence, type ReviewDelegationBinding,
  type ReviewEvidenceArrival, type ReviewResponseReceipt } from "../src";
import { threeOffices } from "./q7-fixtures";

const head = threeOffices();
const scope = { phase: "design", discipline: "layout", deliverable: "plan" } as const;
const template: DeliverableTemplate = { id: "review-template", version: "1", rules: [
  { phases: [scope.phase], disciplines: [scope.discipline], requirements: [{ id: scope.deliverable, label: "Plan", kind: "sheet", requiredStanding: "reviewed" }] },
] };
const who = { kind: "person", provider: "test", subject: "assignee" } as const;
const other = { ...who, subject: "alternate" } as const;
const assignment: ReviewAssignment = { id: "r01", scope, reviewerOrganizationId: "firm-a", reviewerRole: "plan reviewer", reviewer: who, assignedOn: "2026-01-03" };
const artifact = { sourceId: "layout.pdf", revision: "1", digest: "sha256:" + "6".repeat(64) };
const revised = { ...artifact, revision: "2", digest: "sha256:" + "7".repeat(64) };
const assignmentDigest = reviewAssignmentDigest(head.modelId, assignment);
const open = (file = artifact, model = head) => buildDeliverableMatrix(model, template, { receipts: [{ ...scope, artifact: file, receiptRef: "registered-source" }] });
const arrival: ReviewEvidenceArrival = { id: "received-a", assignmentId: assignment.id, assignmentDigest, artifact, arrivedOn: "2026-01-05" };
const response: ReviewResponseReceipt = { id: "decision-a", assignmentId: assignment.id, assignmentDigest, artifact, arrivalId: arrival.id,
  responder: who, decidedOn: "2026-01-07", choice: "accepted" };
const evidence = (resp: ReviewResponseReceipt = response, arrived: ReviewEvidenceArrival = arrival): ReviewAssignmentEvidence => ({ arrivals: [arrived], responses: [resp] });

it("keeps named role, organization, receipt of evidence and dated decision distinct", () => {
  const missing = buildReviewAssignments(buildDeliverableMatrix(head, template), [assignment]).rows[0];
  expect(missing).toMatchObject({ state: "awaiting-input", response: null });
  const notArrived = buildReviewAssignments(open(), [assignment]).rows[0];
  expect(notArrived).toMatchObject({ state: "awaiting-arrival", response: null });
  expect(buildReviewAssignments(open(), [assignment], { arrivals: [arrival] }).rows[0]?.state).toBe("awaiting-response");
  const after = buildReviewAssignments(open(), [assignment], evidence()).rows[0];
  expect(after).toMatchObject({ assignment, arrivals: [arrival], response: { receipt: response, authority: "assigned-person" }, state: "accepted-recorded" });
});

it("preserves the assignment and refuses an old decision after the input revision changes", () => {
  const after = buildReviewAssignments(open(revised), [assignment], evidence()).rows[0];
  expect(after).toMatchObject({ assignment, assignmentDigest, state: "awaiting-arrival", response: null,
    responses: [{ receipt: response, reason: "superseded-input", authority: null }] });
  const reassigned = buildReviewAssignments(open(), [{ ...assignment, reviewer: other }], evidence()).rows[0];
  expect(reassigned).toMatchObject({ state: "awaiting-arrival", response: null, responses: [{ reason: "different-assignment" }] });
});

it("leaves a response unresolved when its evidence receipt is wrong or came later", () => {
  const wrongArrival = buildReviewAssignments(open(), [assignment], evidence({ ...response, arrivalId: "unrelated" })).rows[0];
  expect(wrongArrival).toMatchObject({ state: "awaiting-response", responses: [{ reason: "arrival-not-current" }] });
  const tooEarly = buildReviewAssignments(open(), [assignment], evidence({ ...response, decidedOn: "2026-01-04" })).rows[0];
  expect(tooEarly).toMatchObject({ state: "awaiting-response", responses: [{ reason: "before-arrival" }] });
  expect(() => buildReviewAssignments(open(), [assignment], evidence({ ...response, decidedOn: "2026-02-31" }))).toThrow(/valid YYYY-MM-DD/);
});

it("uses a real verifiable delegation binding and does not accept a chat mention or caller self-assertion", () => {
  const keys = generateKeyPairSync("ed25519");
  const delegated = { ...response, responder: other, delegationRef: "signed-delegation" };
  const binding: ReviewDelegationBinding = { modelId: head.modelId, assignmentDigest, reviewerOrganizationId: assignment.reviewerOrganizationId,
    reviewerRole: assignment.reviewerRole, reviewer: who, delegate: other, artifact, decidedOn: response.decidedOn, delegationRef: "signed-delegation" };
  const signature = sign(null, canonicalBytes(binding), keys.privateKey);
  const authorized = (claim: ReviewDelegationBinding) => verify(null, canonicalBytes(claim), keys.publicKey, signature);
  expect(buildReviewAssignments(open(), [assignment], evidence(delegated)).rows[0]).toMatchObject({ state: "awaiting-response",
    responses: [{ reason: "delegation-not-verified" }] });
  expect(buildReviewAssignments(open(), [assignment], evidence(delegated), authorized).rows[0]).toMatchObject({ state: "accepted-recorded",
    response: { authority: "verified-delegate" } });
  expect(buildReviewAssignments(open(), [assignment], evidence({ ...delegated, decidedOn: "2026-01-08" }), authorized).rows[0]).toMatchObject({
    state: "awaiting-response", responses: [{ reason: "delegation-not-verified" }] });
  expect(buildReviewAssignments(open(revised), [assignment], evidence({ ...delegated, artifact: revised }, { ...arrival, artifact: revised }), authorized)
    .rows[0]?.responses[0]?.reason).toBe("delegation-not-verified");
  expect(() => buildReviewAssignments(open(), [{ ...assignment, reviewer: { ...who, kind: "agent" } }])).toThrow(/chat mention/);
});

it("keeps incompatible same-date responses visible without inventing their ordering", () => {
  const changed: ReviewResponseReceipt = { ...response, id: "decision-b", choice: "changes-requested" };
  const combined = { arrivals: [arrival], responses: [response, changed] };
  expect(buildReviewAssignments(open(), [assignment], combined).rows[0]).toMatchObject({ state: "conflicting-responses", response: null });
  expect(buildReviewAssignments(open(), [assignment], { ...combined, responses: [response, { ...changed, decidedOn: "2026-01-08" }] }).rows[0])
    .toMatchObject({ state: "changes-requested-recorded", response: { receipt: { id: changed.id } } });
});
