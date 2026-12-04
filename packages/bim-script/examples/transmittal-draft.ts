// SPDX-License-Identifier: Apache-2.0
/** An unissued synthetic transmittal scope. The pinned sample values are not authorization. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.label("Draft a local delivery note without sending");
    ctx.note({ publicNote: "Show one selected synthetic attachment and recipient in the unsent review." });
    const draft = documents.transmittalDraft({
      handoffReceipt: "sha256:" + "a".repeat(64), handoffApprovalDigest: "sha256:" + "b".repeat(64), discipline: "mechanical",
      attachments: [
        { name: "page-1.pdf", digest: "sha256:" + "c".repeat(64), bytes: 4500 },
        { name: "page-2.pdf", digest: "sha256:" + "d".repeat(64), bytes: 5300 },
      ],
    }, {
      recipient: { id: "synthetic-review", name: "Synthetic Mechanical Reviewer", discipline: "mechanical" },
      purpose: "review", attachments: ["page-2.pdf"],
    });
    const sheet = documents.sheet(ctx, { number: "G-126", name: "LOCAL TRANSMITTAL REVIEW", discipline: "general" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("transmittal"), ownerId: sheet, at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC TRANSMITTAL DRAFT • NOT SENT", bold: true }] },
        { runs: [{ text: "Recipient: " + draft.manifest.recipient.name + " • Attachment: " + draft.manifest.attachments[0]!.name }] },
        { runs: [{ text: "Authenticate the source and verify the exact reviewed receipt before staging locally." }] },
      ],
    });
    ctx.report("Unsent draft based on supplied pins", draft);
  },
});
