// SPDX-License-Identifier: Apache-2.0
/** Unissued synthetic sequence. The local verification command checks actual bytes and keys. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    ctx.label("Plan the verification of one exact synthetic original");
    ctx.note({ publicNote: "Show the independent role sequence without claiming that anyone has signed." });
    const check = documents.originalVerification({
      projectId: "synthetic-project", modelId: "synthetic-model", documentId: "synthetic-review", revision: "R1", discipline: "mechanical",
      scope: "Review only the selected synthetic design note.",
      original: { digest: "sha256:" + "a".repeat(64), bytes: 3900 },
    });
    const sheet = documents.sheet(ctx, { number: "G-127", name: "INDEPENDENT SIGNATURE REVIEW", discipline: "general" });
    ctx.edit({ type: "create_text_note", itemId: ctx.id("verification-note"), ownerId: sheet, at: { x: 41, y: 58 }, width: 650,
      paragraphs: [
        { runs: [{ text: "SYNTHETIC ORIGINAL VERIFICATION • UNSIGNED", bold: true }] },
        { runs: [{ text: "Sequence: " + check.sequence.join(" • ") }] },
        { runs: [{ text: "An attached report is evidence, not a signature. A different original needs a new check." }] },
      ],
    });
    ctx.report("Unsigned scope and roles only", check);
  },
});
