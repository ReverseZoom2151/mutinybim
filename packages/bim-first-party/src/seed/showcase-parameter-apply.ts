// SPDX-License-Identifier: Apache-2.0
import type { Command, PartTypeDefinition } from "@permitzip/bim-kernel";

const typeId = "demo.portable_box";
const protectedTypeId = "demo.portable_box_locked";
const definition: PartTypeDefinition = {
  familyName: "Portable box", typeName: "Standard", category: "generic",
  instanceParams: [{ name: "setting", label: "Setting", kind: "number", default: 10 }],
  typeParams: [], typeValues: {}, connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, 200], size: [800, 400, 400] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [800, 400] }],
  source: { kind: "script" },
};

/** G-443 has one saved type and an instance whose non-default setting is kept. */
export function showcaseParameterApplyCommands(): readonly Command[] {
  const viewId = "view-g443-parameter-apply";
  const sheetId = "sheet-g443-parameter-apply";
  return [
    { type: "save_part_types", types: [{ typeId, definition }, { typeId: protectedTypeId, definition: { ...definition, typeName: "Governed example" } }] },
    { type: "place_part", partId: "p443-portable-box", typeId, levelId: "L1", position: { x: 20000, y: -6500 },
      offsetMm: 0, mark: "G443-1", values: { setting: 15 } },
    { type: "place_part", partId: "p443-protected-box", typeId: protectedTypeId, levelId: "L1", position: { x: 20800, y: -6950 },
      offsetMm: 0, mark: "G443-2", values: { setting: 15 } },
    { type: "record_determination", determinationId: "det-g443-protected-box", subject: { kind: "element", id: "p443-protected-box" },
      key: "portable_box_review", value: "Approved as recorded", reasoning: "Synthetic approved type for the protected check.",
      publicNote: "Changes to this test box must be reviewed before its shared type changes.", decidedBy: "Showcase reviewer", confidence: "high" },
    { type: "create_view", viewId, name: "Portable parameter fixture", viewType: "floor_plan",
      crop: { min: { x: 18700, y: -7600 }, max: { x: 21300, y: -5400 } }, props: { level: "Level 1", scale: 12, viewTemplateId: "vt-arch-plan" } },
    { type: "create_sheet", sheetId, number: "G-443", name: "ADD PORTABLE PART PARAMETER DEFINITIONS",
      discipline: "general", group: "Coordination", sortOrder: 8443, titleBlock: "ansi_b_mutinybim" },
    { type: "create_text_note", itemId: "note-g443-parameter-apply", ownerId: sheetId, at: { x: 22, y: 17 }, width: 330, textSize: 3.2,
      paragraphs: [
        { runs: [{ text: "ADD PORTABLE PART PARAMETER DEFINITIONS", bold: true }] },
        { runs: [{ text: "Run the part-parameter-definition-apply example. The synthetic box already has a stored setting of 15. The preview adds Review tag and Rated power to the type and keeps that setting and the shape unchanged." }] },
        { runs: [{ text: "Adding fields needs normal approval. Existing definitions are not replaced. The second box has a governing decision and stays protected." }] },
      ] },
    { type: "place_viewport", viewportId: "vp-g443-parameter-apply", sheetId, viewId, center: { x: 216, y: 175 }, scale: 12, title: "none" },
  ];
}
