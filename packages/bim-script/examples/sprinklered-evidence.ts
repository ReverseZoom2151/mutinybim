// SPDX-License-Identifier: Apache-2.0
/** Station 0 is a synthetic review exercise. Printed notes capture the current decision. */
import { building, checks, defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["determination", "sheet"] },
  parameters: {},
  run(ctx) {
    if (checks.sprinklered(ctx).status === "missing") {
      building.setSprinklered(ctx, {
        sprinklered: true, state: "specified", source: "Station 0 specification FP-01",
        decidedBy: "Sample reviewer", reasoning: "The design calls for sprinklers. Field evidence is pending.",
      });
    }
    const review = checks.sprinklered(ctx, ["Area review assumption", "Egress review assumption"]);
    ctx.report("Sprinkler evidence", review);
    ctx.label("Print the sprinkler evidence on two Station 0 review notes");
    ctx.note({ publicNote: "Carry the current evidence stage into the synthetic code review." });
    const sheet = documents.sheet(ctx, { number: "G-165", name: "STATION 0 CODE REVIEW", discipline: "general" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("sprinkler-review"), ownerId: sheet, at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "STATION 0 • DESIGN ASSUMPTIONS", bold: true }] },
        ...review.notes.map((note) => ({ runs: [{ text: note.printed }] })),
        { runs: [{ text: "Evidence source — " + (review.source ?? "Pending review") }] },
        { runs: [{ text: "This snapshot records an assumption. It does not establish compliance." }] },
      ],
    });
  },
});
