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

/** G-442 shows where the clash engine reports no check, not an assumed flat measurement. */
export function showcaseSlopedSlabCoverageSheet(): readonly Command[] {
  const sheetId = "sheet-g442-sloped-slab-coverage";
  const viewId = "view-g442-sloped-slab-coverage";
  const outline = [pt(-12 * FT, -9 * FT), pt(-2 * FT, -9 * FT), pt(-2 * FT, -2 * FT), pt(-12 * FT, -2 * FT)];
  return [
    { type: "create_element", kind: "slab", elementId: "slab-g442-slope", levelId: "L1",
      placement: { kind: "area", outline }, size: { thicknessMm: 150 } },
    { type: "set_element_placement", elementId: "slab-g442-slope", placement: {
      kind: "area", levelId: "L1", outline, offsetMm: 0, vertical: "top", slope: { directionDeg: 31, rise: 0.125 },
    } },
    { type: "create_view", viewId, name: "Sloped Slab Check Coverage", viewType: "floor_plan",
      crop: { min: pt(-14 * FT, -11 * FT), max: pt(0, 0) }, props: { level: "Level 1", scale: 24, discipline: "structure" } },
    { type: "create_sheet", sheetId, number: "G-442", name: "SLOPED SLAB CHECK COVERAGE", discipline: "general", group: "Coordination", sortOrder: 8442, titleBlock: "ansi_b_mutinybim" },
    { type: "create_text_note", itemId: "note-g442-sloped-slab-coverage", ownerId: sheetId, at: pt(22, 18), width: 325, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "SLOPED SLAB CHECK COVERAGE", bold: true }] },
        { runs: [{ text: "This sample slab stores slope direction and rise, but no point at which the saved height applies." }] },
        { runs: [{ text: "The Coordination panel reports clash and clearance not checked. The plan symbol shows the footprint, not a measured height or a pass." }] },
        { runs: [{ text: "For a measured clearance range on supported geometry, see G-441." }] },
      ] },
    { type: "place_viewport", viewportId: "vp-g442-sloped-slab-coverage", sheetId, viewId, center: pt(216, 175), scale: 24, title: "none" },
  ];
}
