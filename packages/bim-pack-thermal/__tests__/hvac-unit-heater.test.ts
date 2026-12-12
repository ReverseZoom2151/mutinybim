// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  asRevision, commandSchema, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import { compileModelToEpJson, validateEpJsonDocument } from "../src";

beforeAll(installFirstPartyAddOns);

type Doc = Record<string, Record<string, Record<string, unknown>>>;

/** One closed room on L1 and one unit heater placed inside it. `connectors` picks the heat source. */
function fixture(heater: { readonly typeName: string; readonly connectors?: readonly unknown[]; readonly sections?: readonly unknown[] }, inRoom = true): ModelState {
  let model: ModelState = { modelId: "unit-heater-proof", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const add = (raw: unknown) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(raw)));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  add({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  add({ type: "create_space", spaces: [
    { spaceId: "store", name: "Storeroom", number: "01", levelId: "L1", ceilingHeightMm: 3000,
      outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }] },
    { spaceId: "office", name: "Office", number: "02", levelId: "L1", ceilingHeightMm: 3000,
      outline: [{ x: 7000, y: 0 }, { x: 11000, y: 0 }, { x: 11000, y: 4000 }, { x: 7000, y: 4000 }] },
  ] });
  add({ type: "place_part", partId: "uh-1", typeId: "fixture:unit-heater", levelId: "L1", position: inRoom ? { x: 1200, y: 1250 } : { x: -5000, y: -5000 },
    mark: "UH-1", partType: {
      familyName: "Synthetic unit heater", typeName: heater.typeName, category: "mechanical_equipment",
      geometry: [{ kind: "box", center: [0, 0, 150], size: [400, 300, 300] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [400, 300] }],
      connectors: heater.connectors ?? [{ id: "power", label: "Power", domain: "electrical", systemKind: "power", position: [0, 0, 200], direction: [0, 0, 1], shape: "none" }],
      ...(heater.sections ? { sections: heater.sections } : {}),
      typeParams: [], typeValues: {}, instanceParams: [], tagFields: [],
      source: { kind: "builtin", libraryVersion: "synthetic" },
    } });
  return model;
}

/** Independent witness: walks the raw file from the zone's equipment connections to the unit, its fan and coil. */
function unitOf(ep: Doc, zone: string) {
  const conn = ep["ZoneHVAC:EquipmentConnections"]?.[`EquipConn_${zone}`];
  const list = ep["ZoneHVAC:EquipmentList"]?.[String(conn?.zone_conditioning_equipment_list_name)];
  const [entry] = (list?.equipment as Record<string, unknown>[] | undefined) ?? [];
  const type = String(entry?.zone_equipment_object_type);
  const unit = ep[type]?.[String(entry?.zone_equipment_name)];
  return { type, unit, conn };
}

it("exports a placed unit heater as a native recirculating EnergyPlus unit through the detailed HVAC topology", () => {
  const compiled = compileModelToEpJson(fixture({ typeName: "Electric unit heater" }), { hvacMode: "detailed" });
  const ep = compiled.epJson as Doc;
  expect(validateEpJsonDocument(ep).errors).toEqual([]);
  const { type, unit, conn } = unitOf(ep, "Zone_01_store");
  expect(type).toBe("ZoneHVAC:UnitHeater");
  // Recirculating: the unit takes room air from the zone exhaust node and returns it to the zone inlet.
  expect(conn?.zone_air_exhaust_node_or_nodelist_name).toBe(unit?.air_inlet_node_name);
  expect(conn?.zone_air_inlet_node_or_nodelist_name).toBe(unit?.air_outlet_node_name);
  const fan = ep[String(unit?.supply_air_fan_object_type)]?.[String(unit?.supply_air_fan_name)];
  const coil = ep[String(unit?.heating_coil_object_type)]?.[String(unit?.heating_coil_name)];
  expect(unit?.supply_air_fan_object_type).toBe("Fan:OnOff");
  expect(unit?.heating_coil_object_type).toBe("Coil:Heating:Electric");
  expect(fan?.air_inlet_node_name).toBe(unit?.air_inlet_node_name);
  expect(coil?.air_inlet_node_name).toBe(fan?.air_outlet_node_name);
  expect(coil?.air_outlet_node_name).toBe(unit?.air_outlet_node_name);
  expect(ep["Schedule:Constant"]?.[String(unit?.supply_air_fan_operating_mode_schedule_name)]?.hourly_value).toBe(0);
  expect(unit?.availability_schedule_name).toBe("AlwaysOn");
  // No outdoor air, no cooling, no ideal-loads substitute for the heated room.
  expect(Object.keys(ep["OutdoorAir:Mixer"] ?? {})).toEqual([]);
  expect(Object.keys(ep["ZoneHVAC:IdealLoadsAirSystem"] ?? {})).toEqual(["IdealLoads_Zone_02_office"]);
  expect(compiled.hvacTopology?.zoneEquipments).toEqual(expect.arrayContaining([
    expect.objectContaining({ zoneName: "Zone_01_store", equipmentKind: "unit_heater", equipmentId: "uh-1", equipmentMark: "UH-1" }),
    expect.objectContaining({ zoneName: "Zone_02_office", equipmentKind: "ideal_loads" }),
  ]));
  expect(compiled.hvacTopology?.mode).toBe("hybrid");
});

it("keeps the old ideal-loads export unless detailed HVAC is asked for", () => {
  const compiled = compileModelToEpJson(fixture({ typeName: "Electric unit heater" }));
  expect(Object.keys((compiled.epJson as Doc)["ZoneHVAC:UnitHeater"] ?? {})).toEqual([]);
  expect(compiled.hvacTopology).toBeUndefined();
});

it("picks a hot-water coil on the heating-water loop, or a gas coil, from the unit's own connectors", () => {
  const hw = compileModelToEpJson(fixture({ typeName: "Hydronic unit heater", connectors: [
    { id: "hws", label: "Heating water supply", domain: "pipe", systemKind: "heating_water_supply", shape: "round", diameter: 20, position: [0, 0, 200], direction: [0, 0, 1], role: "load" },
    { id: "hwr", label: "Heating water return", domain: "pipe", systemKind: "heating_water_return", shape: "round", diameter: 20, position: [50, 0, 200], direction: [0, 0, 1], role: "source" },
  ] }), { hvacMode: "detailed" });
  const hwEp = hw.epJson as Doc;
  expect(validateEpJsonDocument(hwEp).errors).toEqual([]);
  const hwUnit = unitOf(hwEp, "Zone_01_store").unit;
  expect(hwUnit?.heating_coil_object_type).toBe("Coil:Heating:Water");
  expect(hwUnit?.maximum_hot_water_or_steam_flow_rate).toBe("Autosize");
  expect(hw.hvacTopology?.plantLoops.map((l) => l.loopKind)).toEqual(["hw"]);
  expect(JSON.stringify(hwEp["Branch"])).toContain(String(hwUnit?.heating_coil_name));

  const gas = compileModelToEpJson(fixture({ typeName: "Gas-fired unit heater", connectors: [
    { id: "gas", label: "Gas", domain: "pipe", systemKind: "natural_gas", shape: "round", diameter: 15, position: [0, 0, 200], direction: [0, 0, 1], role: "load" },
  ] }), { hvacMode: "detailed" });
  expect(validateEpJsonDocument(gas.epJson as Doc).errors).toEqual([]);
  const gasUnit = unitOf(gas.epJson as Doc, "Zone_01_store").unit;
  expect(gasUnit?.heating_coil_object_type).toBe("Coil:Heating:Fuel");
  expect((gas.epJson as Doc)["Coil:Heating:Fuel"]?.[String(gasUnit?.heating_coil_name)]).toMatchObject({ fuel_type: "NaturalGas" });
});

it("leaves a unit heater that serves no exported room out of the file", () => {
  const compiled = compileModelToEpJson(fixture({ typeName: "Electric unit heater" }, false), { hvacMode: "detailed" });
  expect(Object.keys((compiled.epJson as Doc)["ZoneHVAC:UnitHeater"] ?? {})).toEqual([]);
  expect(compiled.hvacTopology?.mode).toBe("ideal_loads");
});

