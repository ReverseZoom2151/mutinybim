/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { canonicalBytes, payloadDigest, type ModelState } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { compileModelToEpJson, THERMAL_PACK, validateEpJsonDocument, type NativeElectricUnitEvidence } from "../src";
import { nativeElectricFixture } from "./native-electric-unit-fixture";

beforeAll(installFirstPartyAddOns);
const write = (model: ModelState, options?: Record<string, unknown>) => withPackSet(PackSet.create([THERMAL_PACK]), () =>
  exportTo("thermal.epjson", { model, project:{ id:"demo", name:"Electric proof" }, timeStamp:"2026-12-10T10:00:00Z", scope:{ kind:"model" }, options }));
function row(doc: Record<string, unknown>, kind: string, name: string) {
  return (doc[kind] as Record<string, Record<string, unknown>>)[name]!;
}

it("exports the exact native electric heating path and controls without an ideal or plant substitute", () => {
  const { model, evidence } = nativeElectricFixture();
  const baseline = compileModelToEpJson(model);
  const a = write(model, { nativeElectricUnit: evidence });
  const compiled = compileModelToEpJson(model, { nativeElectricUnit: evidence });
  expect(baseline.epJson["ZoneHVAC:IdealLoadsAirSystem"]).toBeDefined();
  expect(a.row.counts).toMatchObject({ nativeElectricUnits: 1, nativeElectricCoils: 1, idealLoadUnits: 0 });
  expect(new TextDecoder().decode(a.bytes)).toBe(compiled.jsonText);
  expect(a.row.digest).toBe(payloadDigest(a.bytes));
  expect(validateEpJsonDocument(compiled.epJson)).toMatchObject({ ok: true, errors: [] });
  expect(compiled.nativeElectricUnit).toMatchObject({ equipmentId: "heater", spaceId: "room", reviewedModelDigest: evidence.modelDigest });
  const doc = compiled.epJson, name = "NativeElectricUnit";
  expect(doc["ZoneHVAC:IdealLoadsAirSystem"]).toBeUndefined();
  expect(doc["ThermostatSetpoint:DualSetpoint"]).toBeUndefined();
  expect(doc.PlantLoop).toBeUndefined();
  expect(doc.AirLoopHVAC).toBeUndefined();
  const fan = row(doc, "Fan:OnOff", name), coil = row(doc, "Coil:Heating:Electric", name), unit = row(doc, "ZoneHVAC:UnitHeater", name);
  expect(fan.air_outlet_node_name).toBe(coil.air_inlet_node_name);
  expect(unit.air_outlet_node_name).toBe(coil.air_outlet_node_name);
  expect(unit.air_inlet_node_name).toBe(fan.air_inlet_node_name);
  expect(unit.heating_coil_object_type).toBe("Coil:Heating:Electric");
  expect(unit.supply_air_fan_operation_during_no_heating).toBe("No");
  expect(row(doc, "Schedule:Constant", String(unit.supply_air_fan_operating_mode_schedule_name)).hourly_value).toBe(0);
  expect(coil).toMatchObject({ nominal_capacity: 5000, efficiency: 0.98 });
  const view = compiled.spaceToZoneName.values().next().value!;
  const conn = row(doc, "ZoneHVAC:EquipmentConnections", "EquipConn_" + view);
  expect(conn.zone_air_inlet_node_or_nodelist_name).toBe(unit.air_outlet_node_name);
  expect(conn.zone_air_exhaust_node_or_nodelist_name).toBe(unit.air_inlet_node_name);
  const thermostat = row(doc, "ZoneControl:Thermostat", "Thermostat_" + view);
  expect(thermostat.control_1_object_type).toBe("ThermostatSetpoint:SingleHeating");
  expect(row(doc, "Schedule:Constant", String(thermostat.control_type_schedule_name)).hourly_value).toBe(1);
  expect(row(doc, "Schedule:Constant", String(row(doc, "ThermostatSetpoint:SingleHeating", name).setpoint_temperature_schedule_name)).hourly_value).toBe(21);
  const off = compileModelToEpJson(model, { nativeElectricUnit: { ...evidence, controls: { ...evidence.controls, availability: 0 } } });
  expect(row(off.epJson, "Schedule:Constant", String(unit.availability_schedule_name)).hourly_value).toBe(0);
  expect(payloadDigest(canonicalBytes(model))).toBe(evidence.modelDigest);
  expect(new TextDecoder().decode(write(model).bytes)).toEqual(baseline.jsonText);
});

it("refuses stale, unsupported, or incomplete component or control input without substituting ideal loads", () => {
  const { model, evidence } = nativeElectricFixture();
  for (const invalid of [null, { ...evidence, revision: 0 }, { ...evidence, sourceRef: undefined },
    { ...evidence, fan: { ...evidence.fan, airflow: { kind: "flow_liquid", value: 0.21 } } },
    { ...evidence, coil: { ...evidence.coil, nominalHeatingCapacity: { kind: "power_real", value: 5000 } } },
    { ...evidence, controls: { ...evidence.controls, availability: 0.5 } },
    { ...evidence, terminal: { ...evidence.terminal, electricalConnectorId: "water" } },
  ]) expect(() => write(model, { nativeElectricUnit: invalid })).toThrow(/no ideal-load substitute/i);
  expect(() => compileModelToEpJson(model, { nativeElectricUnit: evidence, runWeatherFilePeriod: true })).toThrow(/design-day input/);
});

it("does not retrofit a generic part or misreport another saved thermal assignment as supported", () => {
  const { model, evidence } = nativeElectricFixture();
  const type = model.elements["fixture:electric"];
  if (type?.kind !== "part_type") throw new Error("Missing test equipment definition");
  function run(variant: ModelState, basis: NativeElectricUnitEvidence = evidence) {
    return compileModelToEpJson(variant, { nativeElectricUnit: { ...basis, modelDigest: payloadDigest(canonicalBytes(variant)) } });
  }
  const arbitraryType = { ...type, definition: { ...type.definition, typeValues: { epjson_equipment_model: "heat-pump" } } };
  expect(() => run({ ...model, elements: { ...model.elements, [type.id]: arbitraryType } })).toThrow(/explicitly declaring/);
  const heater = model.elements.heater;
  if (heater?.kind !== "part") throw new Error("Missing test heater");
  expect(() => run({ ...model, elements: { ...model.elements, heater: { ...heater, position: { x: -500, y: 100 } } } })).toThrow(/anchor inside/);
  const zone = model.elements["heat-zone"];
  if (zone?.kind !== "zone") throw new Error("Missing test zone");
  expect(() => run({ ...model, elements: { ...model.elements, extra: { ...zone, id: "extra" as typeof zone.id, purpose: "ventilation" } } })).toThrow(/separate thermal or ventilation/);
  const space = model.elements.room;
  if (space?.kind !== "space") throw new Error("Missing test space");
  expect(() => run({ ...model, elements: { ...model.elements, room: { ...space, values: { "mechanical.heating_setpoint_c": 24 } } } })).toThrow(/conflicting heating setpoint/);
});
