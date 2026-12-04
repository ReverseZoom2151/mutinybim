// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Interface training level", elevation: units.mm(0) });
    const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });
    const host = building.wall(ctx, { level, from: at(0, 1000), to: at(6000, 1000), height: units.mm(3100), thickness: units.mm(200) });
    const inletUnit = parts.part("Sample inlet unit", { type: "Training only", category: "mechanical_equipment" });
    inletUnit.box({ length: units.mm(900), width: units.mm(800), height: units.mm(600) });
    inletUnit.connector("front", { id: "inlet", label: "Inlet", shape: "rect", domain: "duct", systemKind: "return_air",
      width: units.mm(300), height: units.mm(200), offset: [units.mm(0), units.mm(0)] });
    const typeId = ctx.id("interface-type");
    ctx.edit({ type: "save_part_types", label: "Sample inlet equipment", types: [{ typeId, definition: inletUnit.build() }] });
    const unit = equipment.place(ctx, { level, type: typeId, at: at(2500, 1850), height: units.mm(1800), mark: "IF-SAMPLE-1" });
    const request = documents.penetrationRequest(ctx, { id: "synthetic-interface-1", mark: "PN-001", title: "Sample wall and inlet interface",
      discipline: "mechanical", ownerId: "coordination-lead", lineageId: "main", levelId: level, hostId: host,
      equipmentId: unit.id, inlet: { elementId: unit.id, portId: "inlet" }, at: { ...at(2500, 1000), z: units.mm(2100) },
      size: { kind: "rectangle", width: units.mm(400), height: units.mm(300) }, tolerance: units.mm(15),
      sleeveOwnerId: "sleeve-installer", firestopOwnerId: "firestop-reviewer", requestedBy: "Sample supplier",
      requestedAt: "2026-12-04T00:00:00Z", reason: "Coordinate the sample equipment inlet before setting the wall penetration." });
    ctx.report("Provisional penetration request", request);
    ctx.report("Current accepted openings", documents.coordinatedOpenings([request], request.basis.inputs));
    ctx.note({ publicNote: "Drafted synthetic geometry for coordination. No penetration, approval or issued schedule was created." });
    ctx.label("Draft a provisional equipment penetration request");
  },
});
