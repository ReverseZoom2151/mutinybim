// SPDX-License-Identifier: Apache-2.0
import type { Command, PenetrationRequestSpec } from "@permitzip/bim-kernel";
import { measure, measureIn } from "@permitzip/bim-units";

export const SHOWCASE_PENETRATION_SHEET = "Q-209";

export function showcasePenetrationSpec(): PenetrationRequestSpec {
  const mm = (value: number) => measure("length", value, "mm");
  return {
    id: "showcase-penetration-01", mark: "PN-SAMPLE-01", title: "Sample return inlet interface",
    discipline: "mechanical", ownerId: "Coordination lead", lineageId: "main", levelId: "L2", hostId: "deck-roof-east",
    equipmentId: "rtu-1", inlet: { elementId: "rtu-1", portId: "return" },
    at: { x: mm(14363), y: mm(5137), z: mm(0) },
    size: { kind: "rectangle", width: mm(660), height: mm(570) },
    tolerance: mm(15), sleeveOwnerId: "Sample sleeve installer", firestopOwnerId: "Sample firestop reviewer",
    requestedBy: "Sample equipment supplier", requestedAt: "2026-12-04T00:00:00Z",
    reason: "Confirm the synthetic return inlet against the proposed roof deck penetration.",
  };
}

export function showcasePenetrationPlate(): readonly Command[] {
  const request = showcasePenetrationSpec();
  const mm = (value: Parameters<typeof measureIn>[0]) => measureIn(value, "mm").toFixed(0);
  const size = request.size.kind === "circle" ? `Diameter ${mm(request.size.diameter)} mm`
    : `${mm(request.size.width)} x ${mm(request.size.height)} mm`;
  return [
    { type: "create_sheet", sheetId: "sheet-q209-penetration", number: SHOWCASE_PENETRATION_SHEET, name: "PROVISIONAL PENETRATION REQUEST",
      discipline: "general", group: "Coordination", sortOrder: 809, titleBlock: "ansi_b_mutinybim" },
    { type: "create_view", viewId: "view-q209-penetration", name: "Roof deck and RTU-1 return", viewType: "floor_plan",
      crop: { min: { x: 13000, y: 3500 }, max: { x: 17200, y: 6700 } }, props: { level: "Level 2", scale: 32, discipline: "mechanical" } },
    { type: "place_viewport", viewportId: "vp-q209-penetration", sheetId: "sheet-q209-penetration", viewId: "view-q209-penetration",
      center: { x: 170, y: 160 } },
    { type: "create_text_note", itemId: "note-q209-penetration", ownerId: "sheet-q209-penetration", at: { x: 25, y: 29 }, width: 300, textSize: 4.2,
      paragraphs: [
        { runs: [{ text: `${request.mark} · PROVISIONAL, NOT SCHEDULED`, bold: true }] },
        { runs: [{ text: "East roof deck · RTU-1 return inlet · Level 2. This sheet does not authorize a cut or an installation." }] },
        { runs: [{ text: `Requested size ${size}. Proposed center ${mm(request.at.x)}, ${mm(request.at.y)}, ${mm(request.at.z)} mm in model level coordinates. Requested tolerance ±${mm(request.tolerance)} mm.` }] },
        { runs: [{ text: `Sleeve: ${request.sleeveOwnerId}. Firestop: ${request.firestopOwnerId}. Requested by: ${request.requestedBy}.` }] },
        { runs: [{ text: "Review the pinned deck and inlet in the openings register. A changed deck, superseding source drawing or moved inlet returns the request to review, even inside the requested tolerance." }] },
      ],
    },
  ];
}
