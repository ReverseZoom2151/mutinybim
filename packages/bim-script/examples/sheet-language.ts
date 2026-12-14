// SPDX-License-Identifier: Apache-2.0
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { kinds: ["sheet"] },
  parameters: {},
  run(ctx) {
    ctx.label("Use French title block labels on a synthetic draft");
    ctx.note({ publicNote: "Review French printed labels without changing the authored project details." });
    const id = documents.sheet(ctx, {
      number: "G-126", name: "STUDIO INDEX", titleBlock: "ansi_b_mutinybim",
      fields: { project_name: "Studio North", project_number: "P-126", drawn_by: "A. Example" },
    });
    documents.setSheet(ctx, id, { titleBlockLocale: "fr" });
    const sheet = ctx.model.get(id);
    if (sheet.kind === "sheet") ctx.report("Draft sheet", { id, title: sheet.title, language: sheet.props?.titleBlockLocale });
  },
});
