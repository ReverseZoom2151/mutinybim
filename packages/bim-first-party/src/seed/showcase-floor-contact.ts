// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/** The existing Level 2 slab, its stair opening and three named spaces. No new geometry. */
export function showcaseFloorContactCommands(): readonly Command[] {
  const viewId = "view-g444-floor-contact";
  const sheetId = "sheet-g444-floor-contact";
  return [
    { type: "create_view", viewId, name: "Read the Level 2 floor contact", viewType: "floor_plan",
      crop: { min: { x: -600, y: -600 }, max: { x: 10963, y: 9134 } },
      props: { level: "Level 2", scale: 48, viewTemplateId: "vt-arch-plan" } },
    { type: "create_sheet", sheetId, number: "G-444", name: "PLAN COVERAGE AND MODELED FLOOR CONTACT",
      discipline: "general", group: "Coordination", sortOrder: 8444, titleBlock: "ansi_b_mutinybim" },
    { type: "create_text_note", itemId: "note-g444-floor-contact", ownerId: sheetId, at: { x: 22, y: 17 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "PLAN COVERAGE AND MODELED FLOOR CONTACT", bold: true }] },
        { runs: [{ text: "Run the floor-room-contact example with use_showcase on to compare the two modes on the saved Level 2 slab and three room outlines. Both subtract the saved stair opening. The contact report also tests the stacked Level 1 space." }] },
        { runs: [{ text: "In the synthetic sample, a raised room overlaps in plan but does not touch the slab. The gable roof, curved surfaces and missing room geometry cannot be checked by this horizontal slab method. Neither result certifies installed contact or structural support." }] },
      ] },
    { type: "place_viewport", viewportId: "vp-g444-floor-contact", sheetId, viewId, center: { x: 216, y: 175 }, scale: 48, title: "none" },
  ];
}
