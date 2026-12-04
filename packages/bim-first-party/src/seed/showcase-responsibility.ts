// SPDX-License-Identifier: Apache-2.0
import { asElementId, coordinationElementInput, draftCoordinationResponsibilities, type Command, type ModelState } from "@permitzip/bim-kernel";

export function showcaseResponsibilityFinding(model: ModelState) {
  const host = coordinationElementInput(model, "main", asElementId("ftg-2b"));
  if (!host) throw new Error("Missing Showcase interface footing.");
  return draftCoordinationResponsibilities(model, { id: "foundation-responsibility", title: "Foundation interface", kind: "finding",
    ownerId: "Coordination lead", discipline: "structure", location: { modelId: model.modelId, levelId: "L1", atMm: { x: 6096, y: 4267, z: 0 } },
    inputs: [host],
  }, {
    zoneId: "zone-q210-foundation", lineageId: "main",
    parties: [{ id: "supplier", name: "Sample supplier" }, { id: "customer", name: "Sample customer" }],
    claims: [{ role: "supply", state: "unresolved", candidates: ["supplier", "customer"], note: "The scope lists both parties but assigns neither." },
      { role: "design", state: "named", partyId: "customer", note: "The customer design team is proposed, not assigned." },
      { role: "install", state: "unresolved", candidates: ["customer"], note: "No order authorizes installation." },
      { role: "verify", state: "unresolved", candidates: [], note: "An independent verifier has not been nominated." }],
    deliverables: [{ id: "support-reactions", name: "Equipment support reactions", role: "design", state: "missing" }],
  });
}

export function showcaseResponsibilityPlate(): readonly Command[] {
  return [
    { type: "create_zone", zoneId: "zone-q210-foundation", name: "Sample foundation interface", purpose: "structural_load_area",
      outline: { levelId: "L1", outline: [{x:4900,y:3100},{x:7200,y:3100},{x:7200,y:5200},{x:4900,y:5200}] } },
    { type: "create_sheet", sheetId: "sheet-q210-responsibility", number: "Q-210", name: "FOUNDATION INTERFACE RESPONSIBILITIES",
      discipline: "general", group: "Coordination", sortOrder: 810, titleBlock: "ansi_b_mutinybim" },
    { type: "create_view", viewId: "view-q210-interface", name: "Foundation interface F2B", viewType: "floor_plan",
      crop: { min: { x: 3900, y: 1600 }, max: { x: 8200, y: 6100 } }, props: { level: "Level 1", scale: 44, discipline: "structure" } },
    { type: "place_viewport", viewportId: "vp-q210-interface", sheetId: "sheet-q210-responsibility", viewId: "view-q210-interface", center: { x: 170, y: 161 } },
    { type: "create_text_note", itemId: "note-q210-interface", ownerId: "sheet-q210-responsibility", at: { x: 25, y: 28 }, width: 290, textSize: 4.1,
      paragraphs: [
        { runs: [{ text: "SUPPLIER / CUSTOMER INTERFACE · REVIEW ONLY", bold: true }] },
        { runs: [{ text: "Supply unresolved: Sample supplier and Sample customer are both named. Neither is assigned." }] },
        { runs: [{ text: "Design: Sample customer proposed. Install and independent verification still unconfirmed." }] },
        { runs: [{ text: "Missing deliverable: equipment support reactions. Review the current footing and zone in the coordination register before recording a decision." }] },
      ],
    },
  ];
}
