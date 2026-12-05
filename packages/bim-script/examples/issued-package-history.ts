// SPDX-License-Identifier: Apache-2.0
/** Explore proposed archive scope. The local CLI checks the actual issued bytes and signatures. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { preview_sheet: { type: "boolean", label: "Preview the synthetic review sheet", default: true } },
  run(ctx, { preview_sheet }) {
    ctx.label("Review proposed slots for two synthetic issues");
    const first = documents.issuedPackageScope({
      series: "sample-coordination", issueName: "Coordination Issue R1", issuer: "sample-issuer",
      distribution: { purpose: "Drawing review", recipientGroups: ["Project reviewers"] },
    });
    const successor = documents.issuedPackageScope({
      ...first.scope, issueName: "Coordination Issue R2",
      supersedes: { slot: first.slot, receipt: "sha256:" + "a".repeat(64) },
    });
    ctx.report("Proposed issue slots (synthetic, no signatures or packages)", { first, successor });
    if (!preview_sheet) return;
    ctx.note({ publicNote: "Draft example of how a successor points to the exact earlier receipt without changing it." });
    const sheet = documents.sheet(ctx, { number: "G-153", name: "ISSUE HISTORY REVIEW", discipline: "general" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("issue-history-note"), ownerId: sheet, at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC ISSUE HISTORY • UNISSUED PLAN", bold: true }] },
        { runs: [{ text: `${first.slot} — ${first.scope.issueName}. ${successor.slot} — ${successor.scope.issueName}.` }] },
        { runs: [{ text: "A new receipt points back to the original. Nobody signs or sends from this example." }] },
      ],
    });
  },
});
