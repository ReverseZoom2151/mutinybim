// SPDX-License-Identifier: Apache-2.0
/** Inspect the selected Showcase sheet before using Print set in the editor. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const sheet = ctx.model.find("sheet-g025-title");
    if (sheet?.kind !== "sheet") {
      ctx.report("Print set review", { note: "Open Showcase and select G-025 in Print set." });
      return;
    }
    const proof = documents.proofSheet(ctx, sheet.id, { labelsOnly: true, maxFindings: 5 });
    ctx.report("Print set review", {
      number: sheet.number, title: sheet.title, labelLanguage: sheet.props?.titleBlockRow ? "library" : sheet.props?.titleBlockLocale ?? "en", counts: proof.counts,
      next: "In Sheets, open Print set and expand the findings. Select only G-025. Check the printed page number against the receipt.",
    });
  },
});
