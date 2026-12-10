// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, units } from "@permitzip/bim-script";

// Paste exact reviewed evidence supplied by the host after saving the separate test layout.
// Leaving this empty stages the synthetic layout only, with no simulation or export before approval.
const reviewedEvidence = "";
const exportLevelId = "";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    if (reviewedEvidence) {
      if (!exportLevelId) throw new Error("Name the saved single-zone test level.");
      documents.exportModel(ctx, { format: "thermal.epjson", scope: { level: exportLevelId },
        label: "Reviewed native electric unit", fileName: "native-electric-unit.epjson", nativeElectricUnitEvidence: reviewedEvidence });
      return;
    }
    const level = building.level(ctx, { name: "Electric unit test level", elevation: units.m(35) });
    const room = ctx.id("electric-room");
    const zone = ctx.id("electric-zone");
    const terminal = ctx.id("electric-unit");
    const typeId = ctx.id("electric-type");
    ctx.edit({ type: "create_space", spaces: [{ spaceId: room, name: "Synthetic electric-heating test", number: "EHT-01",
      levelId: level, ceilingHeightMm: 3000, outline: [{x:40000,y:40000},{x:46000,y:40000},{x:46000,y:44000},{x:40000,y:44000}] }] });
    ctx.edit({ type: "place_part", partId: terminal, typeId, levelId: level, position: { x: 42000, y: 41000 }, offsetMm: 0,
      mark: "EHT-1", partType: {
        familyName: "Synthetic recirculating electric unit", typeName: "Electric resistance fan heater",
        category: "mechanical_equipment", geometry: [{ kind:"box", center:[0,0,150], size:[500,300,300] }],
        symbol: [{ kind:"rect", center:[0,0], size:[500,300] }],
        connectors: [{ id:"power", label:"Power", domain:"electrical", systemKind:"power", position:[0,0,100], direction:[0,0,1], shape:"none" }],
        typeParams: [{ name:"epjson_equipment_model", kind:"text", label:"Declared thermal appliance" }],
        typeValues: { epjson_equipment_model: "recirculating-electric-unit-heater" }, instanceParams: [], tagFields: [],
        source: { kind:"builtin", libraryVersion:"synthetic" },
      },
    });
    ctx.edit({ type: "create_zone", zoneId: zone, name: "Synthetic electric-heating zone", purpose:"thermal", spaceIds: [room], servedBy: terminal });
    ctx.report("Native witness IDs", { level, room, zone, terminal, typeId, electricalConnectorId:"power" });
    ctx.label("Prepare one synthetic native electric heater and test zone");
    ctx.note({ publicNote: "Synthetic proof only. Fixture not released for design or installation." });
  },
});
