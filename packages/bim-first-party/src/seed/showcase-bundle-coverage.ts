// SPDX-License-Identifier: Apache-2.0
import { reviewDrawingBundle, type Command } from "@permitzip/bim-kernel";

/** Issue-review example. All drawings and bytes on the plate are made up. */
export function showcaseBundleCoveragePlate(): readonly Command[] {
  const dxf = (reference: string) => new TextEncoder().encode([0, "SECTION", 2, "BLOCKS",
    0, "BLOCK", 2, "REF", 70, 4, 1, reference, 0, "ENDBLK", 0, "ENDSEC", 0, "EOF", ""].join("\n"));
  const bundle = reviewDrawingBundle({ bundleId: "Showcase drawing bundle", revision: "01", files: [
    { path: "plans/A.dxf", role: "drawing", original: dxf("../refs/frame.dxf") },
    { path: "refs/frame.dxf", role: "asset", original: dxf("details/joists.dxf") },
    { path: "plots/review.pdf", role: "pdf-fallback", original: new TextEncoder().encode("%PDF-1.4 synthetic supplied fallback") },
  ] });
  const needed = bundle.dependencies.find((reference) => reference.state === "missing");
  return [
    { type: "create_sheet", sheetId: "sheet-q209-bundle", number: "Q-209", name: "DRAWING BUNDLE DEPENDENCIES",
      discipline: "general", group: "Coordination", sortOrder: 809 },
    { type: "create_text_note", itemId: "note-q209-bundle", ownerId: "sheet-q209-bundle", at: { x: 41, y: 52 }, width: 625,
      paragraphs: [
        { runs: [{ text: "DRAWING BUNDLE · REVIEW COPY", bold: true }] },
        { runs: [{ text: `CAD coverage: ${bundle.cadCoverage}. ${bundle.dependencies.length} declarations inspected.` }] },
        { runs: [{ text: `Required: ${needed?.expectedSlot ?? "none"} (declared by ${needed?.from ?? "none"}).` }] },
        { runs: [{ text: `Separate fallback PDF: ${bundle.fallbackPdfs[0]?.path ?? "none"}. It does not repair CAD coverage.` }] },
        { runs: [{ text: "Use the CAD bundle inspector to pin supplied files and explain missing links. This sheet only previews synthetic inputs." }] },
      ],
    },
  ];
}
