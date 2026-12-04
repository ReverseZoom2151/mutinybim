// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    // The sample authors and pins two independent models and deliberately omits the third source.
    const report = documents.federationInspection({ example: "shifted-disciplines" });
    ctx.report("Federated inspection evidence", report);
    // This optional example sheet is local only. The inspection itself never edits a source.
    const sheet = documents.sheet(ctx, { number: "Q-990", name: "Synthetic cross-source inspection", titleBlock: "ansi_b_mutinybim" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("review-note"), ownerId: sheet, at: { x: 26, y: 40 }, width: 290,
      textSize: 4, paragraphs: [{ runs: [{ text: `${report.counts.candidates} candidates. ${report.counts.missing} selected references without solids. No clearance established.` }] }] });
    ctx.note({ publicNote: "Drafted a synthetic inspection note. The authored source snapshots were not changed." });
    ctx.label("Inspect shifted discipline sources without certifying clearance");
  },
});
