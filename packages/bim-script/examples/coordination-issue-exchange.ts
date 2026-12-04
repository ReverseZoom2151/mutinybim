// SPDX-License-Identifier: Apache-2.0
/** Preview a synthetic issue and portable response, and optionally keep a local review-only sheet. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.label("Review the synthetic EX-17 issue and proposed response without deciding it");
    const packet = documents.coordinationIssuePacket({ example: "synthetic-sleeve" });
    const reply = documents.coordinationIssueResponse(packet, {
      responseId: "synthetic-ex17-reply-1", assertedResponder: "Sample Structure Reviewer", respondedAt: "2026-01-01T11:00:00Z",
      disposition: "proposed_resolution", publicMessage: "Position proposed on the cited host revision. Local coordination approval is still needed.",
    });
    ctx.report("Scoped issue packet", packet);
    ctx.report("Proposed response only", reply);
    ctx.report("Current accepted openings for the empty example register", documents.coordinatedOpenings([], []));

    // Applying this script saves only a practice sheet. The original issue and opening stay untouched.
    ctx.note({ publicNote: "Save a synthetic coordination review sheet. No issues, responses, or opening approvals are changed." });
    const sheet = documents.sheet(ctx, { number: "Q-989", name: "Synthetic EX-17 issue packet — review only" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("ex17-note"), ownerId: sheet, at: { x: 41, y: 52 }, width: 580,
      paragraphs: [packet.publicTitle, packet.publicNote, "Response: proposed resolution only. No current opening was accepted."].map((text) => ({ runs: [{ text }] })) });
  },
});
