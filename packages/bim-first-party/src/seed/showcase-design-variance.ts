// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/** A synthetic, unissued plate for reviewing deviations against a pinned feasibility basis. */
export function showcaseDesignVariancePlate(): readonly Command[] {
  return [
    { type: "create_sheet", sheetId: "sheet-g020-variance", number: "G-020", name: "DESIGN VARIANCE REVIEW",
      discipline: "general", group: "Coordination", sortOrder: 809 },
    { type: "create_text_note", itemId: "note-g020-variance", ownerId: "sheet-g020-variance", at: { x: 41, y: 58 }, width: 625,
      paragraphs: [
        { runs: [{ text: "FEASIBILITY TO DETAILED DESIGN · REVIEW COPY", bold: true }] },
        { runs: [{ text: "This synthetic evidence sheet is not an approval. Review the selected native determinations and the original source revisions." }] },
        { runs: [{ text: "Change: the synthetic service clearance goes from 1000 mm to 1100 mm. The affected drawing and its revision must be pinned explicitly." }] },
        { runs: [{ text: "Missing detail is unresolved. A deletion needs exact revised source evidence. Review an explicit disposition before signing an individual deviation." }] },
        { runs: [{ text: "Run the design-variance script example for all five states. An authorized local reviewer signs a separate receipt. The signed feasibility basis stays untouched." }] },
      ],
    },
  ];
}
