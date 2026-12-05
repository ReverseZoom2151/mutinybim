// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents, type DeliverableTemplate, type ReviewAssignment, type ReviewAssignmentEvidence } from "@permitzip/bim-script";

const scope = { phase: "design", discipline: "layout", deliverable: "plan" } as const;
const template: DeliverableTemplate = { id: "sample-review-template", version: "1", rules: [
  { phases: [scope.phase], disciplines: [scope.discipline], requirements: [
    { id: scope.deliverable, kind: "sheet", label: "Layout plan", requiredStanding: "reviewed" },
  ] },
] };
const assignment: ReviewAssignment = { id: "sample-review", scope, reviewerOrganizationId: "sample-design-team",
  reviewerRole: "lead reviewer", reviewer: { kind: "person", provider: "example", subject: "sample-reviewer" }, assignedOn: "2026-03-01" };
const original = { sourceId: "sample-layout.pdf", revision: "1", digest: "sha256:" + "2".repeat(64) };
const revised = { ...original, revision: "2", digest: "sha256:" + "3".repeat(64) };

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    const args = { template, assignments: [assignment] };
    const { assignmentDigest } = documents.reviewAssignments(ctx, args).rows[0]!;
    const binding = { assignmentId: assignment.id, assignmentDigest };
    const evidence: ReviewAssignmentEvidence = { arrivals: [
      { ...binding, id: "sample-arrival-1", artifact: original, arrivedOn: "2026-03-02" },
    ], responses: [
      { ...binding, id: "sample-response-1", artifact: original, arrivalId: "sample-arrival-1", responder: assignment.reviewer,
        decidedOn: "2026-03-03", choice: "accepted" },
    ] };
    const report = (artifact: typeof original) => documents.reviewAssignments(ctx, { ...args, evidence,
      deliveries: { receipts: [{ ...scope, artifact, receiptRef: `sample-file-${artifact.revision}` }] } });
    const before = report(original);
    const after = report(revised);
    ctx.report("Named review before and after the drawing revision", { before, after });

    // Optional Showcase display. Leave this out for a read-only review.
    const sheet = documents.sheet(ctx, { number: "G-962", name: "Synthetic review assignments" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("review-notes"), ownerId: sheet,
      at: { x: 70, y: 120 }, width: 420, textSize: 5,
      paragraphs: [
        { runs: [{ text: "SAMPLE REVIEW ASSIGNMENT", bold: true }] },
        { runs: [{ text: `Original — ${before.rows[0]?.state}` }] },
        { runs: [{ text: `Revised — ${after.rows[0]?.state}, same ${after.rows[0]?.assignment.reviewerRole}` }] },
      ] });
    ctx.note({ publicNote: "Place a synthetic example of how a new drawing affects review evidence without changing the reviewer." });
    ctx.label("Show the same reviewer on the revised drawing");
  },
});
