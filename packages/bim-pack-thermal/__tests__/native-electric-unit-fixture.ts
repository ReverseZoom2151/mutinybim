// SPDX-License-Identifier: Apache-2.0
import { asRevision, canonicalBytes, commandSchema, DEFAULT_SETTINGS, executeCommand, payloadDigest, type ModelState } from "@permitzip/bim-kernel";
import type { NativeElectricUnitEvidence } from "../src";

export function nativeElectricFixture() {
  let model: ModelState = { modelId: "native-electric-proof", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  function add(raw: unknown) {
    const cmd = commandSchema.parse(raw);
    const result = executeCommand(model, cmd);
    if (!result.ok) throw new Error(result.error.message);
    model = { ...result.model, revision: asRevision(model.revision + 1) };
  }
  add({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  add({ type: "create_space", spaces: [{ spaceId: "room", name: "Electric proof room", number: "01", levelId: "L1", ceilingHeightMm: 3000,
    outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }] }] });
  add({ type: "place_part", partId: "heater", typeId: "fixture:electric", levelId: "L1", position: { x: 1200, y: 1250 }, offsetMm: 0,
    mark: "EHT-01", partType: {
      familyName: "Synthetic recirculating electric unit", typeName: "Electric unit heater", category: "mechanical_equipment",
      geometry: [{ kind: "box", center: [0, 0, 150], size: [400, 300, 300] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [400, 300] }],
      connectors: [{ id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 200], direction: [0, 0, 1], shape: "none" }],
      typeParams: [{ kind: "text", name: "epjson_equipment_model", label: "Thermal appliance" }],
      typeValues: { epjson_equipment_model: "recirculating-electric-unit-heater" }, instanceParams: [], tagFields: [],
      source: { kind: "builtin", libraryVersion: "synthetic" },
    },
  });
  add({ type: "create_zone", zoneId: "heat-zone", name: "Synthetic electric zone", purpose: "thermal", spaceIds: ["room"], servedBy: "heater" });
  const q = <K extends string>(kind: K, value: number) => ({ kind, value });
  const evidence: NativeElectricUnitEvidence = {
    topology: "recirculating-electric-unit-heater", modelId: model.modelId, revision: model.revision,
    modelDigest: payloadDigest(canonicalBytes(model)), thermalZoneId: "heat-zone", spaceId: "room", sourceRef: "synthetic-rated-curve-1",
    terminal: { partId: "heater", typeId: "fixture:electric", electricalConnectorId: "power" },
    fan: { airflow: q("flow_air", 0.21), pressureRise: q("pressure", 110), totalEfficiency: q("ratio", 0.65),
      motorEfficiency: q("ratio", 0.85), motorHeatToAir: q("ratio", 1) },
    coil: { nominalHeatingCapacity: q("thermal_power", 5000), efficiency: q("ratio", 0.98) },
    controls: { heatingSetpoint: q("temperature", 294.15), mode: "heating-only-cycling", availability: 1 },
  };
  return { model, evidence };
}
