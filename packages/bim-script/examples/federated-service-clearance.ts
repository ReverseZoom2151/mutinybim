// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: { report_only: { type: "boolean", label: "Only report the pinned source evidence", default: false } },
  run(ctx, values) {
    const report = documents.federationInspection({ example: "linked-service-clearance" });
    ctx.report("Pinned cross-source service evidence", report);
    if (values.report_only) return;
    ctx.label("Document a synthetic linked-service review");
    ctx.note({ publicNote: "Drafted a synthetic review note. The pinned source models were not changed." });
    const sheet = documents.sheet(ctx, { number: "Q-991", name: "Synthetic linked service review", titleBlock: "ansi_b_mutinybim" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("service-note"), ownerId: sheet, at: { x: 26, y: 40 }, width: 290,
      paragraphs: [
        { runs: [{ text: "PINNED LINKED-SERVICE REVIEW", bold: true }] },
        { runs: [{ text: "The linked wall has a measured overlap with one rectangular duct and a measured gap to the other." }] },
        { runs: [{ text: "The round duct is bounds only. The unavailable source is not checked. No clearance is established." }] },
      ],
    });
  },
});
