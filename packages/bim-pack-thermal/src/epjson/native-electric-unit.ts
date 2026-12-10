// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, elementsOfKind, payloadDigest, pointInPolygon, spacesOfZone, type BimElement, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";
import { resolveSpaceInternalLoads } from "../internal-loads";

const id = z.string().min(1).max(120);
const quantity = <K extends string>(kind: K, value = z.number().finite().positive()) => z.strictObject({ kind: z.literal(kind), value });
const efficiency = quantity("ratio", z.number().positive().max(1));
const fraction = quantity("ratio", z.number().min(0).max(1));

/** Host-reviewed SI ratings and a fixed operating mode on an exact writer-visible saved model. */
export const nativeElectricUnitEvidenceSchema = z.strictObject({
  topology: z.literal("recirculating-electric-unit-heater"),
  modelId: id,
  revision: z.number().int().min(0),
  modelDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  thermalZoneId: id,
  spaceId: id,
  sourceRef: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/),
  terminal: z.strictObject({ partId: id, typeId: id, electricalConnectorId: id }),
  fan: z.strictObject({
    airflow: quantity("flow_air"), pressureRise: quantity("pressure"), totalEfficiency: efficiency,
    motorEfficiency: efficiency, motorHeatToAir: fraction,
  }),
  coil: z.strictObject({ nominalHeatingCapacity: quantity("thermal_power"), efficiency }),
  controls: z.strictObject({
    mode: z.literal("heating-only-cycling"),
    heatingSetpoint: quantity("temperature", z.number().min(213.15).max(473.15)),
    availability: z.union([z.literal(0), z.literal(1)]),
  }),
});
export type NativeElectricUnitEvidence = z.infer<typeof nativeElectricUnitEvidenceSchema>;

const fail = (why: string): never => { throw new Error("Native electric unit export unavailable: " + why + " No ideal-load substitute was produced."); };
const live = (row: BimElement | undefined) => row !== undefined && !("deleted" in row && row.deleted);
const terminalClass = "recirculating-electric-unit-heater";

export function addNativeElectricUnit(model: ModelState, doc: Record<string, unknown>, input: unknown, zones: ReadonlyMap<ElementId, string>) {
  const parsed = nativeElectricUnitEvidenceSchema.safeParse(input);
  if (!parsed.success) return fail("Missing or unsupported reviewed equipment data (" + parsed.error.issues[0]?.path.join(".") + ").");
  const e = parsed.data;
  if (e.modelId !== model.modelId || e.revision !== model.revision || e.modelDigest !== payloadDigest(canonicalBytes(model))) {
    return fail("The evidence does not match this saved model and revision.");
  }
  const zone = model.elements[e.thermalZoneId], space = model.elements[e.spaceId], zoneName = zones.get(e.spaceId as ElementId);
  const related = zone?.kind === "zone" ? spacesOfZone(model.elements, zone.id) : [];
  if (!zoneName || zones.size !== 1 || zone?.kind !== "zone" || !live(zone) || zone.purpose !== "thermal" ||
      zone.servedBy !== e.terminal.partId || related.length !== 1 || related[0]?.id !== e.spaceId ||
      space?.kind !== "space" || !space.levelId || !live(space)) {
    return fail("Select exactly one compiled native space and its reviewed thermal zone equipment assignment.");
  }
  if (elementsOfKind(model.elements, "zone").some(other => live(other) && other.id !== zone.id && other.servedBy &&
      (other.purpose === "thermal" || other.purpose === "ventilation") && spacesOfZone(model.elements, other.id).some(s => s.id === e.spaceId))) {
    return fail("A separate thermal or ventilation assignment is present for the selected space.");
  }
  const terminal = model.elements[e.terminal.partId], type = model.elements[e.terminal.typeId];
  if (terminal?.kind !== "part" || !live(terminal) || terminal.planned || !Number.isFinite(terminal.position.x) || !Number.isFinite(terminal.position.y) ||
      terminal.levelId !== space.levelId || terminal.typeId !== e.terminal.typeId || type?.kind !== "part_type" || !live(type) ||
      type.definition.category !== "mechanical_equipment" || !type.definition.typeParams.some(p => p.name === "epjson_equipment_model" && p.kind === "text") ||
      type.definition.typeValues.epjson_equipment_model !== terminalClass) {
    return fail("The same-level placed equipment needs its exact native type explicitly declaring a recirculating electric unit heater.");
  }
  const outline = space.bounds.kind === "outline" || (space.bounds.kind === "bounded" && !space.bounds.open) ? space.bounds.outline : null;
  if (!outline || !pointInPolygon(terminal.position, outline, 0.001)) {
    return fail("The placed recirculating unit needs an anchor inside the named closed plan space.");
  }
  const [electrical] = type.definition.connectors;
  if (type.definition.connectors.length !== 1 || electrical?.id !== e.terminal.electricalConnectorId ||
      electrical.domain !== "electrical" || electrical.systemKind !== "power" || electrical.shape !== "none" ||
      Object.keys(terminal.links ?? {}).length > 0) {
    return fail("Use the native unit's one electrical connector. External air, water, refrigerant or other physical networks are unsupported.");
  }
  const heatingC = e.controls.heatingSetpoint.value - 273.15;
  const authored = resolveSpaceInternalLoads(model, space, 0);
  if (authored.coolingSetpointC !== undefined ||
      (authored.heatingSetpointC !== undefined && Math.abs(heatingC - authored.heatingSetpointC) > 0.005)) {
    return fail("Authored room cooling or a conflicting heating setpoint would not be preserved by this heating-only control.");
  }
  if (!Number.isFinite(e.fan.pressureRise.value * e.fan.airflow.value / e.fan.totalEfficiency.value) ||
      !Number.isFinite(e.coil.nominalHeatingCapacity.value / e.coil.efficiency.value)) {
    return fail("The rated fan or coil input cannot be represented.");
  }

  const name = "NativeElectricUnit";
  const n = (suffix: string) => name + "_" + suffix;
  function put(kind: string, values: Record<string, unknown>, key = name) {
    const objects = (doc[kind] ??= {}) as Record<string, unknown>;
    objects[key] = values;
  }
  const availability = n("Availability"), heat = n("RoomSetpoint"), control = n("SingleHeating"), fanMode = n("Cycling");
  put("Schedule:Constant", { schedule_type_limits_name: "Fraction", hourly_value: e.controls.availability }, availability);
  put("Schedule:Constant", { schedule_type_limits_name: "Temperature", hourly_value: heatingC }, heat);
  put("Schedule:Constant", { schedule_type_limits_name: "ControlType", hourly_value: 1 }, control);
  put("Schedule:Constant", { schedule_type_limits_name: "Fraction", hourly_value: 0 }, fanMode);
  put("ThermostatSetpoint:SingleHeating", { setpoint_temperature_schedule_name: heat });
  delete doc["ThermostatSetpoint:DualSetpoint"];
  put("ZoneControl:Thermostat", { zone_or_zonelist_name: zoneName, control_type_schedule_name: control,
    control_1_object_type: "ThermostatSetpoint:SingleHeating", control_1_name: name }, "Thermostat_" + zoneName);

  delete doc["ZoneHVAC:IdealLoadsAirSystem"];
  const roomExhaust = n("RoomExhaust"), fanOut = n("FanOut"), roomInlet = n("RoomInlet"), list = "EquipList_" + zoneName;
  put("ZoneHVAC:EquipmentList", { load_distribution_scheme: "SequentialLoad", equipment: [{
    zone_equipment_object_type: "ZoneHVAC:UnitHeater", zone_equipment_name: name,
    zone_equipment_cooling_sequence: 0, zone_equipment_heating_or_no_load_sequence: 1,
  }] }, list);
  put("ZoneHVAC:EquipmentConnections", { zone_name: zoneName, zone_conditioning_equipment_list_name: list,
    zone_air_exhaust_node_or_nodelist_name: roomExhaust, zone_air_inlet_node_or_nodelist_name: roomInlet, zone_air_node_name: zoneName + "_AirNode",
  }, "EquipConn_" + zoneName);
  put("ZoneHVAC:UnitHeater", { availability_schedule_name: availability, air_inlet_node_name: roomExhaust, air_outlet_node_name: roomInlet,
    supply_air_fan_object_type: "Fan:OnOff", supply_air_fan_name: name, maximum_supply_air_flow_rate: e.fan.airflow.value,
    heating_coil_object_type: "Coil:Heating:Electric", heating_coil_name: name, supply_air_fan_operating_mode_schedule_name: fanMode,
    supply_air_fan_operation_during_no_heating: "No",
  });
  put("Fan:OnOff", { availability_schedule_name: availability, air_inlet_node_name: roomExhaust, air_outlet_node_name: fanOut,
    fan_total_efficiency: e.fan.totalEfficiency.value, pressure_rise: e.fan.pressureRise.value,
    maximum_flow_rate: e.fan.airflow.value, motor_efficiency: e.fan.motorEfficiency.value, motor_in_airstream_fraction: e.fan.motorHeatToAir.value,
  });
  put("Coil:Heating:Electric", { availability_schedule_name: availability, air_inlet_node_name: fanOut, air_outlet_node_name: roomInlet,
    nominal_capacity: e.coil.nominalHeatingCapacity.value, efficiency: e.coil.efficiency.value,
  });
  for (const [label, variable] of [["Heat", "Heating Coil Heating Rate"], ["CoilPower", "Heating Coil Electricity Rate"], ["FanPower", "Fan Electricity Rate"]]) {
    put("Output:Variable", { key_value: name, variable_name: variable, reporting_frequency: "Hourly" }, n(label!));
  }
  return { equipmentName: name, zoneId: zone.id, spaceId: space.id, equipmentId: terminal.id, reviewedModelDigest: e.modelDigest,
    evidenceDigest: payloadDigest(canonicalBytes(e)), ratingsSourceRef: e.sourceRef };
}
