// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest } from "../authorship/canonical";
import type { AuthorRef } from "../authorship/types";
import type { DeliverableArtifact, DeliverableMatrix, DeliverableScope } from "./deliverable-matrix";

export interface ReviewAssignment {
  readonly id: string;
  readonly scope: DeliverableScope;
  readonly reviewerOrganizationId: string;
  readonly reviewerRole: string;
  readonly reviewer: AuthorRef;
  readonly assignedOn: string;
}

export interface ReviewEvidenceArrival {
  readonly id: string;
  readonly assignmentId: string;
  readonly assignmentDigest: string;
  readonly artifact: DeliverableArtifact;
  readonly arrivedOn: string;
}

export type ReviewChoice = "accepted" | "changes-requested" | "declined";

export interface ReviewResponseReceipt {
  readonly id: string;
  readonly assignmentId: string;
  readonly assignmentDigest: string;
  readonly artifact: DeliverableArtifact;
  readonly arrivalId: string;
  readonly responder: AuthorRef;
  readonly decidedOn: string;
  readonly choice: ReviewChoice;
  readonly delegationRef?: string;
}

export interface ReviewAssignmentEvidence {
  readonly arrivals?: readonly ReviewEvidenceArrival[];
  readonly responses?: readonly ReviewResponseReceipt[];
}

export interface ReviewDelegationBinding {
  readonly modelId: string;
  readonly assignmentDigest: string;
  readonly reviewerOrganizationId: string;
  readonly reviewerRole: string;
  readonly reviewer: Pick<AuthorRef, "provider" | "subject" | "kind">;
  readonly delegate: Pick<AuthorRef, "provider" | "subject" | "kind">;
  readonly artifact: DeliverableArtifact;
  readonly decidedOn: string;
  readonly delegationRef: string;
}

/** Host verifies the effective delegated authority for the exact person, date and input. Script text cannot provide this function. */
export type ReviewDelegationLookup = (binding: ReviewDelegationBinding) => boolean;

export type ReviewReceiptReason = "different-assignment" | "superseded-input" | "arrival-not-current" | "before-assignment" |
  "before-arrival" | "reviewer-not-assigned" | "delegation-not-verified";

export interface ReviewResponseEvidence {
  readonly receipt: ReviewResponseReceipt;
  readonly authority: "assigned-person" | "verified-delegate" | null;
  readonly reason: ReviewReceiptReason | null;
}

export interface ReviewAssignmentRow {
  readonly assignment: ReviewAssignment;
  readonly assignmentDigest: string;
  readonly artifact: DeliverableArtifact | null;
  readonly arrivals: readonly ReviewEvidenceArrival[];
  readonly responses: readonly ReviewResponseEvidence[];
  readonly response: ReviewResponseEvidence | null;
  readonly state: "awaiting-input" | "awaiting-arrival" | "awaiting-response" | "conflicting-responses" |
    "accepted-recorded" | "changes-requested-recorded" | "declined-recorded";
}

export interface ReviewAssignmentsReport {
  readonly modelId: string;
  readonly modelRevision: number;
  readonly rows: readonly ReviewAssignmentRow[];
  readonly delegationChecked: boolean;
}

const sha = /^sha256:[a-f0-9]{64}$/;
const dayFormat = /^\d{4}-\d{2}-\d{2}$/;
const choice = ["accepted", "changes-requested", "declined"] as const;
const scopeKey = ({ phase, discipline, deliverable }: DeliverableScope) => JSON.stringify([phase, discipline, deliverable]);
const identity = ({ provider, subject, kind }: AuthorRef) => ({ provider, subject, kind });
const samePerson = (a: AuthorRef, b: AuthorRef) => a.kind === "person" && b.kind === "person" && a.provider === b.provider && a.subject === b.subject;
const sameArtifact = (a: DeliverableArtifact, b: DeliverableArtifact | null) => b !== null && a.sourceId === b.sourceId && a.revision === b.revision && a.digest === b.digest;
const order = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function name(value: unknown, what: string): asserts value is string {
  if (typeof value !== "string" || !value || value.length > 240 || value !== value.trim() || /\p{Cc}/u.test(value)) {
    throw new Error(`Name ${what} in the review register.`);
  }
}

function day(value: string, what: string): void {
  const parsed = dayFormat.test(value) ? new Date(`${value}T00:00:00.000Z`) : null;
  if (!parsed || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error(`Use a valid YYYY-MM-DD date for ${what}.`);
  }
}

function person(value: AuthorRef, what: string): void {
  if (value?.kind !== "person") throw new Error(`Name a real person as ${what}. An agent or a chat mention cannot stand in for one.`);
  name(value.provider, "the person's identity provider");
  name(value.subject, "the person's stable account id");
}

function artifactPin(value: DeliverableArtifact): void {
  name(value?.sourceId, "the artifact source");
  name(value.revision, "the revision on the artifact");
  if (!sha.test(value.digest)) throw new Error("Pin the complete SHA-256 digest of the evidence file.");
}

/** A changed delivery does not replace the declared reviewer, and a changed assignment cannot inherit prior receipts. */
export function reviewAssignmentDigest(modelId: string, assignment: ReviewAssignment): string {
  return payloadDigest(canonicalBytes({ domain: "mutiny.review-assignment.v1", modelId, id: assignment.id,
    scope: { phase: assignment.scope.phase, discipline: assignment.scope.discipline, deliverable: assignment.scope.deliverable },
    organization: assignment.reviewerOrganizationId, role: assignment.reviewerRole,
    reviewer: identity(assignment.reviewer), assignedOn: assignment.assignedOn }));
}

/** Report exact scoped evidence and decision dates. A recorded response is not a signature or permission to issue. */
export function buildReviewAssignments(matrix: DeliverableMatrix, assignments: readonly ReviewAssignment[],
  evidence: ReviewAssignmentEvidence = {}, verifiedDelegation?: ReviewDelegationLookup): ReviewAssignmentsReport {
  if (!assignments.length || assignments.length > 1_000 || (evidence.arrivals?.length ?? 0) + (evidence.responses?.length ?? 0) > 10_000) {
    throw new Error("Review one to 1,000 assignments and up to 10,000 receipts at a time.");
  }
  const matrixRows = new Map(matrix.rows.map((row) => [scopeKey(row), row]));
  const declared = new Map<string, ReviewAssignment>();
  const arrivals = new Map<string, ReviewEvidenceArrival>(), responses = new Map<string, ReviewResponseReceipt>();
  const arrivalsByAssignment = new Map<string, ReviewEvidenceArrival[]>(), responsesByAssignment = new Map<string, ReviewResponseReceipt[]>();
  for (const assignment of assignments) {
    name(assignment.id, "the assignment");
    name(assignment.reviewerOrganizationId, "the responsible organization");
    name(assignment.reviewerRole, "the responsible role");
    person(assignment.reviewer, "the assigned reviewer");
    day(assignment.assignedOn, "the assignment");
    if (!matrixRows.has(scopeKey(assignment.scope))) throw new Error("Assign a reviewer only to a declared matrix row.");
    if (declared.has(assignment.id)) throw new Error("Assign each review id only once.");
    declared.set(assignment.id, assignment);
  }
  for (const at of evidence.arrivals ?? []) {
    name(at.id, "the evidence receipt");
    artifactPin(at.artifact);
    day(at.arrivedOn, "the evidence arrival");
    if (!declared.has(at.assignmentId) || !sha.test(at.assignmentDigest) || arrivals.has(at.id)) throw new Error("Each arrival needs a unique receipt id and an exact declared assignment.");
    arrivals.set(at.id, at);
    const list = arrivalsByAssignment.get(at.assignmentId) ?? [];
    if (!arrivalsByAssignment.has(at.assignmentId)) arrivalsByAssignment.set(at.assignmentId, list);
    list.push(at);
  }
  for (const r of evidence.responses ?? []) {
    name(r.id, "the response receipt");
    name(r.arrivalId, "the response's evidence receipt");
    artifactPin(r.artifact);
    person(r.responder, "the person giving the response");
    day(r.decidedOn, "the review decision");
    if (r.delegationRef !== undefined) name(r.delegationRef, "the claimed delegation");
    if (!declared.has(r.assignmentId) || !sha.test(r.assignmentDigest) || responses.has(r.id) || !choice.includes(r.choice)) {
      throw new Error("Each response needs a unique receipt id, exact declared assignment and known decision.");
    }
    responses.set(r.id, r);
    const list = responsesByAssignment.get(r.assignmentId) ?? [];
    if (!responsesByAssignment.has(r.assignmentId)) responsesByAssignment.set(r.assignmentId, list);
    list.push(r);
  }
  const rows = assignments.map((assignment): ReviewAssignmentRow => {
    const assignmentDigest = reviewAssignmentDigest(matrix.modelId, assignment);
    const row = matrixRows.get(scopeKey(assignment.scope))!;
    const artifact = row.status === "waived" ? null : row.receipt?.artifact ?? null;
    const scopeArrivals = arrivalsByAssignment.get(assignment.id) ?? [];
    const currentArrivals = new Set(scopeArrivals.filter((a) => a.assignmentDigest === assignmentDigest &&
      sameArtifact(a.artifact, artifact) && a.arrivedOn >= assignment.assignedOn).map(({ id }) => id));
    const responseEvidence = [...(responsesByAssignment.get(assignment.id) ?? [])].sort((a, b) => order(b.decidedOn, a.decidedOn) || order(a.id, b.id))
      .map((receipt): ReviewResponseEvidence => {
        const refuse = (reason: ReviewReceiptReason): ReviewResponseEvidence => ({ receipt, reason, authority: null });
        if (receipt.assignmentDigest !== assignmentDigest) return refuse("different-assignment");
        if (!sameArtifact(receipt.artifact, artifact)) return refuse("superseded-input");
        if (receipt.decidedOn < assignment.assignedOn) return refuse("before-assignment");
        if (!currentArrivals.has(receipt.arrivalId)) return refuse("arrival-not-current");
        if (receipt.decidedOn < arrivals.get(receipt.arrivalId)!.arrivedOn) return refuse("before-arrival");
        if (samePerson(assignment.reviewer, receipt.responder)) return { receipt, reason: null, authority: "assigned-person" };
        if (!receipt.delegationRef) return refuse("reviewer-not-assigned");
        const allowed = verifiedDelegation?.({ modelId: matrix.modelId, assignmentDigest, reviewerOrganizationId: assignment.reviewerOrganizationId,
          reviewerRole: assignment.reviewerRole, reviewer: identity(assignment.reviewer), delegate: identity(receipt.responder),
          artifact: receipt.artifact, decidedOn: receipt.decidedOn, delegationRef: receipt.delegationRef });
        return allowed === true ? { receipt, reason: null, authority: "verified-delegate" } : refuse("delegation-not-verified");
      });
    const valid = responseEvidence.filter(({ authority }) => authority !== null);
    const latest = valid[0];
    // Two responses on one recorded day with different decisions do not invent an ordering.
    const conflict = latest && valid.some((r) => r.receipt.decidedOn === latest.receipt.decidedOn && r.receipt.choice !== latest.receipt.choice);
    const response = conflict ? null : latest ?? null;
    const state = !artifact ? "awaiting-input" : !currentArrivals.size ? "awaiting-arrival" : conflict ? "conflicting-responses" :
      response ? `${response.receipt.choice}-recorded` as const : "awaiting-response";
    return { assignment, assignmentDigest, artifact, arrivals: scopeArrivals, responses: responseEvidence, response, state };
  });
  return { modelId: matrix.modelId, modelRevision: matrix.modelRevision, rows, delegationChecked: verifiedDelegation !== undefined };
}
