// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const FT = 304.8;
const pt = (x: number, y: number) => ({ x, y });

/**
 * G-441: the two return-air flex runs the clash check reports as a range.
 * A round section is measured as a 12-sided ring, so a gap that measures just
 * over the clearance is only an upper bound; the check now says "may be too
 * close" with the least and the measured gap instead of passing the pair.
 */
export function showcaseFacetedClearanceSheet(): readonly Command[] {
  const sheetId = "sheet-g441-faceted-clearance";
  const viewId = "view-g441-faceted-clearance";
  return [
    {
      type: "create_view",
      viewId,
      name: "Return Air Flex Near the Structure",
      viewType: "floor_plan",
      crop: { min: pt(18 * FT, 13 * FT), max: pt(50 * FT, 28 * FT) },
      props: { level: "Level 1", scale: 48, viewTemplateId: "vt-mech-hvac" },
    },
    {
      type: "create_sheet",
      sheetId,
      number: "G-441",
      name: "ROUND SECTIONS NEAR THE CLEARANCE",
      discipline: "general",
      group: "Coordination",
      sortOrder: 8441,
      titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note",
      itemId: "note-g441-faceted-clearance",
      ownerId: sheetId,
      at: { x: 22, y: 17 },
      width: 330,
      textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "ROUND SECTIONS NEAR THE CLEARANCE", bold: true }] },
        { runs: [{ text: "The clash check measures a round duct or pipe as a 12-sided ring, so its measured gap is an upper bound. A pair that measures just clear of the clearance, but whose least possible gap is inside it, is reported as a range in the Coordination panel (rule clash-soft):" }] },
        { runs: [{ text: "Return air flex at the roof deck east: 1.928\" to 2.133\" from the slab (clearance 0'-2\")." }] },
        { runs: [{ text: "Return air flex under the Level 2 slab: 1.894\" to 2.098\" from the slab (clearance 0'-2\")." }] },
        { runs: [{ text: "Measure the real gap, or give the flex 1/8\" more room." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g441-faceted-clearance", sheetId, viewId, center: { x: 216, y: 175 }, scale: 48, title: "none" },
  ];
}
