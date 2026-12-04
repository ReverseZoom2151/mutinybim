// SPDX-License-Identifier: Apache-2.0
/** Inspect a fictional consultant drawing bundle and preview a synthetic review plate. */
import { defineScript, documents } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {},
  run(ctx) {
    const shape = (name: string, ref: string) => [0, "SECTION", 2, "BLOCKS", 0, "BLOCK", 2, name, 70, 4, 1, ref, 0, "ENDBLK", 0, "ENDSEC", 0, "EOF", ""].join("\n");
    const path = "plans/review.dxf", frame = "refs/frame.dxf";
    const manifest = { bundleId: "Synthetic drawing package", revision: "02", files: [
      { path, role: "drawing" }, { path: frame, role: "asset" }, { path: "plots/review.pdf", role: "pdf-fallback" },
    ] };
    const answer = documents.inspectDrawingBundle(manifest, [
      { path, encoding: "utf8", content: shape("FRAME", "../refs/frame.dxf") },
      { path: frame, encoding: "utf8", content: shape("JOISTS", "details/joists.dxf") },
      { path: "plots/review.pdf", encoding: "utf8", content: "%PDF-1.4 synthetic supplied fallback" },
    ]);
    ctx.report("CAD dependency evidence", {
      pinned: answer.pinned, receipt: answer.receipt, cadCoverage: answer.cadCoverage, dependencies: answer.dependencies, fallbackPdfs: answer.fallbackPdfs,
    });

    const sheet = documents.sheet(ctx, { number: "Q-210", name: "Synthetic dependency review" });
    const missing = answer.dependencies.find((entry) => entry.state === "missing");
    ctx.edit({ type: "create_text_note", itemId: ctx.id("bundle-proof"), ownerId: sheet, at: { x: 41, y: 52 }, width: 625,
      paragraphs: [
        { runs: [{ text: "DRAWING BUNDLE · REVIEW COPY", bold: true }] },
        { runs: [{ text: `Missing path: ${missing?.expectedSlot ?? "none"}.` }] },
        { runs: [{ text: "The fallback PDF does not satisfy a missing CAD dependency. No drawings have been placed." }] },
      ],
    });
    ctx.note({ publicNote: "This synthetic inspection plate explains a drawing dependency, without placing the drawing or accepting the fallback as CAD." });
    ctx.label("Review a drawing bundle and explain which nested file is missing");
  },
});
