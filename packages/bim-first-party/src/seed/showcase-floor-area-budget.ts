// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/** The programme G-442 states for the Level 2 terrace slab. */
export const SHOWCASE_TERRACE_BUDGET = {
  slabId: "slab-l2-terrace",
  roomIds: ["sp-204"],
  targetsFt2: { "sp-204": 78 },
  reserveFt2: 4,
} as const;

/**
 * G-442: the Level 2 terrace slab set against a stated programme. The note
 * gives what `building.floorRoomCoverage` returns for the slab, the balcony
 * terrace room, a 78 ft² target and a 4 ft² reserve; the sheet test checks
 * the figures against the check itself.
 */
export function showcaseFloorAreaBudgetSheet(): readonly Command[] {
  const sheetId = "sheet-g442-floor-area-budget";
  return [
    {
      type: "create_sheet",
      sheetId,
      number: "G-442",
      name: "TERRACE FLOOR AREA BUDGET",
      discipline: "general",
      group: "Coordination",
      sortOrder: 8442,
      titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note",
      itemId: "note-g442-floor-area-budget",
      ownerId: sheetId,
      at: { x: 22, y: 17 },
      width: 330,
      textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "TERRACE FLOOR AREA BUDGET", bold: true }] },
        { runs: [{ text: "The Level 2 terrace slab checked against the balcony terrace (204), with a target of 78 ft² for the room and 4 ft² held in reserve:" }] },
        { runs: [{ text: "Floor 84.17 ft². Targets 78.00 ft², reserve 4.00 ft², unprogrammed 2.17 ft². Within budget." }] },
        { runs: [{ text: "Balcony terrace (204): modelled 80.00 ft², 2.00 ft² over its target." }] },
        { runs: [{ text: "Unclaimed by any room: 4.17 ft² in 2 regions." }] },
        { runs: [{ text: "Only the named rooms count. These figures show the seeded example; rerun the budget check after edits." }] },
      ],
    },
  ];
}
