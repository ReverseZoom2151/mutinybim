// SPDX-License-Identifier: Apache-2.0

import {
  canonicalBytes, connectorAccepts, elementsOfKind, partConnector, payloadDigest, spacesOfZone,
  type BimElement, type ElementId, type ModelState, type PartInstance, type PortRef,
} from "@permitzip/bim-kernel";
import { z } from "zod";

const id = z.string().min(1).max(120);
const quantity = <K extends string>(kind: K, value = z.number().positive()) => z.strictObject({ kind: z.literal(kind), value });
const temperature = quantity("temperature", z.number().min(273.15).max(373.15));
const positiveRatio = quantity("ratio", z.number().positive().max(1));
const ratio = quantity("ratio", z.number().min(0).max(1));

/** Canonical SI ratings on one exact saved input. All performance fields are supplied; IDs alone are not ratings. */
export const nativeHotWaterUnitEvidenceSchema = z.strictObject({
  topology: z.literal("district-water-unit-heater"),
  modelId: id,
  revision: z.number().int().min(0),
  modelDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  thermalZoneId: id,
  spaceId: id,
  terminal: z.strictObject({
    partId: id, typeId: id, waterInlet: id, waterOutlet: id,
    airFlow: quantity("flow_air"),
    fanPressure: quantity("pressure"), fanEfficiency: positiveRatio,
    fanMotorEfficiency: positiveRatio, motorHeatToAir: ratio,
    coilThermalResistance: quantity("thermal_resistance"),
  }),
  plantBoundary: z.strictObject({
    partId: id, typeId: id, waterOutlet: id, waterInlet: id,
    districtHeatingCapacity: quantity("thermal_power"),
    waterFlow: quantity("flow_liquid"),
    loopVolume: quantity("volume"),
    loopSupplyTemperature: temperature,
    loopMinimumTemperature: temperature,
    loopMaximumTemperature: temperature,
    loopDesignTemperatureDrop: quantity("temperature_delta"),
    pumpHead: quantity("pressure"), pumpInputPower: quantity("power_real"),
    pumpMotorEfficiency: positiveRatio, motorHeatToWater: ratio,
  }),
  supplyPipeId: id,
  returnPipeId: id,
  controls: z.strictObject({
    mode: z.literal("heating-only-cycling"),
    heatingSetpoint: temperature,
    availability: z.union([z.literal(0), z.literal(1)]),
  }),
});
export type NativeHotWaterUnitEvidence = z.infer<typeof nativeHotWaterUnitEvidenceSchema>;

const notSupported = (reason: string): never => { throw new Error(`Native hot-water export unavailable: ${reason} No ideal-load substitute was produced.`); };
const isLive = (record: BimElement | undefined) => record !== undefined && !("deleted" in record && record.deleted);
const samePort = (a: PortRef | undefined, elementId: string, port: string) => a?.elementId === elementId && a.port === port;
const celsius = (q: NativeHotWaterUnitEvidence["controls"]["heatingSetpoint"]) => q.value - 273.15;

function checkedEvidence(model: ModelState, input: unknown, zones: ReadonlyMap<ElementId, string>) {
  const result = nativeHotWaterUnitEvidenceSchema.safeParse(input);
  if (!result.success) return notSupported(`component data are missing or unsupported (${result.error.issues[0]?.path.join(".")}).`);
  const e = result.data;
  if (e.modelId !== model.modelId || e.revision !== model.revision || e.modelDigest !== payloadDigest(canonicalBytes(model))) {
    return notSupported("component evidence does not name this exact saved model.");
  }
  const zone = model.elements[e.thermalZoneId];
  const zoneName = [...zones].find(([spaceId]) => spaceId === e.spaceId)?.[1];
  const members = zone?.kind === "zone" ? spacesOfZone(model.elements, zone.id) : [];
  if (!zoneName || zones.size !== 1 || zone?.kind !== "zone" || !isLive(zone) || zone.purpose !== "thermal" ||
      zone.servedBy !== e.terminal.partId || members.length !== 1 || members[0]?.id !== e.spaceId) {
    return notSupported("exactly one compiled space with the named native heating equipment assignment is supported.");
  }
  if (elementsOfKind(model.elements, "zone").some((other) => other.id !== zone.id && isLive(other) && other.servedBy &&
    (other.purpose === "thermal" || other.purpose === "ventilation") && spacesOfZone(model.elements, other.id).some((s) => s.id === e.spaceId))) {
    return notSupported("another native system is also assigned to the selected space.");
  }
  function part(ref: { partId: string; typeId: string }) {
    const p = model.elements[ref.partId];
    const type = model.elements[ref.typeId];
    if (p?.kind !== "part" || p.planned || !isLive(p) || p.typeId !== ref.typeId || type?.kind !== "part_type" || !isLive(type) || type.definition.category !== "mechanical_equipment") {
      return notSupported("a named component and its exact native type must be placed and present.");
    }
    return { p, type };
  }
  const unit = part(e.terminal);
  const plant = part(e.plantBoundary);
  const space = model.elements[e.spaceId];
  if (space?.kind !== "space" || !space.levelId || unit.p.id === plant.p.id || unit.p.levelId !== space.levelId ||
      plant.p.levelId !== space.levelId || e.supplyPipeId === e.returnPipeId ||
      e.terminal.waterInlet === e.terminal.waterOutlet || e.plantBoundary.waterInlet === e.plantBoundary.waterOutlet) {
    return notSupported("one same-level closed hydronic pair between distinct placed components is required.");
  }
  const levelId = space.levelId;
  if ([unit.p, plant.p].some((p) => Object.keys(p.links ?? {}).length !== 2 || Object.keys(p.served ?? {}).length > 0 || p.feeds?.length)) {
    return notSupported("additional routes or services on the named equipment are outside this first topology.");
  }
  function pipe(id: string, service: "hydronic_supply" | "hydronic_return", from: typeof unit, inlet: string, to: typeof unit, outlet: string) {
    const run = model.elements[id];
    const sys = run?.kind === "run_segment" ? model.elements[run.systemId] : undefined;
    if (run?.kind !== "run_segment" || !isLive(run) || run.levelId !== levelId || run.domain !== "pipe" ||
        run.size.shape !== "pipe" || run.branches.length || run.flex || sys?.kind !== "mep_system" ||
        !isLive(sys) || sys.domain !== "pipe" || sys.systemKind !== service ||
        elementsOfKind(model.elements, "run_segment", "run_fitting").some((r) => r.id !== id && isLive(r) && r.systemId === sys.id)) {
      return notSupported(`the named ${service} system must contain only its one unbranched native pipe.`);
    }
    const a = partConnector(from.p, from.type, inlet);
    const b = partConnector(to.p, to.type, outlet);
    if (!a || !b || a.connector.domain !== "pipe" || b.connector.domain !== "pipe" ||
        a.connector.systemKind !== service || b.connector.systemKind !== service ||
        !connectorAccepts(a.connector, run.size) || !connectorAccepts(b.connector, run.size) ||
        from.type.definition.connectors.find((c) => c.id === inlet)?.flowDirection !== "out" ||
        to.type.definition.connectors.find((c) => c.id === outlet)?.flowDirection !== "in") {
      return notSupported(`the named ${service} connectors do not match the stored pipe and flow directions.`);
    }
    const linked = (part: PartInstance, connector: string, location: NonNullable<typeof a>["position"], port: "start" | "end") =>
      Math.hypot(location.x - run[port].x, location.y - run[port].y, location.z - run[port].z) <= model.settings.connectorToleranceMm &&
      samePort(run.links[port], part.id, connector) && samePort(part.links?.[connector], run.id, port);
    if (!(linked(from.p, inlet, a.position, "start") && linked(to.p, outlet, b.position, "end")) &&
        !(linked(from.p, inlet, a.position, "end") && linked(to.p, outlet, b.position, "start"))) {
      return notSupported(`the named ${service} pipe does not join both named ports reciprocally.`);
    }
    return sys.id;
  }
  const supply = pipe(e.supplyPipeId, "hydronic_supply", plant, e.plantBoundary.waterOutlet, unit, e.terminal.waterInlet);
  const ret = pipe(e.returnPipeId, "hydronic_return", unit, e.terminal.waterOutlet, plant, e.plantBoundary.waterInlet);
  const p = e.plantBoundary;
  if (!(p.loopMaximumTemperature.value > p.loopSupplyTemperature.value &&
      p.loopSupplyTemperature.value - p.loopDesignTemperatureDrop.value >= p.loopMinimumTemperature.value &&
      p.loopSupplyTemperature.value > e.controls.heatingSetpoint.value &&
      Number.isFinite(1 / e.terminal.coilThermalResistance.value))) {
    return notSupported("the supplied heating ratings or their loop and control ranges contradict one another.");
  }
  return { e, zoneName, systems: [supply, ret] };
}

/** Write the supported equipment graph into the existing thermal export. Nothing here sizes the installation. */
export function addNativeHotWaterUnit(model: ModelState, doc: Record<string, unknown>, input: unknown,
  zones: ReadonlyMap<ElementId, string>) {
  const { e, zoneName, systems } = checkedEvidence(model, input, zones);
  const t = e.terminal, p = e.plantBoundary;
  const name = "NativeHotWaterUnit";
  const family = {
    terminal: "ZoneHVAC:UnitHeater", fan: "Fan:OnOff", coil: "Coil:Heating:Water",
    pump: "Pump:ConstantSpeed", source: "DistrictHeating:Water",
  };
  const n = (suffix: string) => `${name}_${suffix}`;
  function add(kind: string, values: Record<string, unknown>, key = name) {
    const objects = (doc[kind] ??= {}) as Record<string, unknown>;
    objects[key] = values;
  }
  const available = n("Availability"), setpoint = n("PlantSupplySetpoint"), roomSetpoint = n("RoomSetpoint"), singleHeating = n("SingleHeating");
  add("Schedule:Constant", { schedule_type_limits_name: "Fraction", hourly_value: e.controls.availability }, available);
  add("Schedule:Constant", { schedule_type_limits_name: "Temperature", hourly_value: celsius(p.loopSupplyTemperature) }, setpoint);
  add("Schedule:Constant", { schedule_type_limits_name: "Temperature", hourly_value: celsius(e.controls.heatingSetpoint) }, roomSetpoint);
  add("Schedule:Constant", { schedule_type_limits_name: "ControlType", hourly_value: 1 }, singleHeating);
  add("ThermostatSetpoint:SingleHeating", { setpoint_temperature_schedule_name: roomSetpoint });
  delete doc["ThermostatSetpoint:DualSetpoint"];
  add("ZoneControl:Thermostat", {
    zone_or_zonelist_name: zoneName, control_type_schedule_name: singleHeating,
    control_1_object_type: "ThermostatSetpoint:SingleHeating", control_1_name: name,
  }, `Thermostat_${zoneName}`);

  delete doc["ZoneHVAC:IdealLoadsAirSystem"];
  const roomIn = n("RoomIn"), roomOut = n("RoomOut"), fanOut = n("FanOut");
  const plantIn = n("PlantIn"), pumpOut = n("PumpOut"), plantOut = n("PlantOut");
  const waterIn = n("CoilWaterIn"), waterOut = n("CoilWaterOut");
  const equipList = `EquipList_${zoneName}`;
  add("ZoneHVAC:EquipmentList", {
    load_distribution_scheme: "SequentialLoad",
    equipment: [{ zone_equipment_object_type: family.terminal, zone_equipment_name: name,
      zone_equipment_cooling_sequence: 1, zone_equipment_heating_or_no_load_sequence: 1 }],
  }, equipList);
  add("ZoneHVAC:EquipmentConnections", {
    zone_name: zoneName, zone_conditioning_equipment_list_name: equipList,
    zone_air_inlet_node_or_nodelist_name: roomIn, zone_air_exhaust_node_or_nodelist_name: roomOut,
    zone_air_node_name: `${zoneName}_AirNode`,
  }, `EquipConn_${zoneName}`);
  add(family.terminal, {
    availability_schedule_name: available, air_inlet_node_name: roomOut, air_outlet_node_name: roomIn,
    supply_air_fan_object_type: family.fan, supply_air_fan_name: name,
    maximum_supply_air_flow_rate: t.airFlow.value, heating_coil_object_type: family.coil, heating_coil_name: name,
    supply_air_fan_operation_during_no_heating: "No",
    maximum_hot_water_or_steam_flow_rate: p.waterFlow.value, minimum_hot_water_or_steam_flow_rate: 0,
  });
  add(family.fan, {
    availability_schedule_name: available, air_inlet_node_name: roomOut, air_outlet_node_name: fanOut,
    pressure_rise: t.fanPressure.value, fan_total_efficiency: t.fanEfficiency.value, maximum_flow_rate: t.airFlow.value,
    motor_efficiency: t.fanMotorEfficiency.value, motor_in_airstream_fraction: t.motorHeatToAir.value,
  });
  add(family.coil, {
    availability_schedule_name: available, air_inlet_node_name: fanOut, air_outlet_node_name: roomIn,
    water_inlet_node_name: waterIn, water_outlet_node_name: waterOut,
    performance_input_method: "UFactorTimesAreaAndDesignWaterFlowRate",
    u_factor_times_area_value: 1 / t.coilThermalResistance.value, maximum_water_flow_rate: p.waterFlow.value,
    design_water_temperature_difference: p.loopDesignTemperatureDrop.value,
  });
  add(family.pump, {
    inlet_node_name: plantIn, outlet_node_name: pumpOut, design_flow_rate: p.waterFlow.value,
    design_pump_head: p.pumpHead.value, design_power_consumption: p.pumpInputPower.value,
    motor_efficiency: p.pumpMotorEfficiency.value, fraction_of_motor_inefficiencies_to_fluid_stream: p.motorHeatToWater.value,
    pump_control_type: "Intermittent",
  });
  add(family.source, {
    hot_water_inlet_node_name: pumpOut, hot_water_outlet_node_name: plantOut,
    nominal_capacity: p.districtHeatingCapacity.value, capacity_fraction_schedule_name: available,
  });
  const component = (type: string, inlet: string, outlet: string) => ({
    component_object_type: type, component_name: name, component_inlet_node_name: inlet, component_outlet_node_name: outlet,
  });
  const supplyBranch = n("SupplyBranch"), demandBranch = n("DemandBranch");
  const supplyList = n("SupplyList"), demandList = n("DemandList");
  add("Branch", { components: [component(family.pump, plantIn, pumpOut), component(family.source, pumpOut, plantOut)] }, supplyBranch);
  add("Branch", { components: [component(family.coil, waterIn, waterOut)] }, demandBranch);
  add("BranchList", { branches: [{ branch_name: supplyBranch }] }, supplyList);
  add("BranchList", { branches: [{ branch_name: demandBranch }] }, demandList);
  add("PlantLoop", {
    fluid_type: "Water", plant_equipment_operation_scheme_name: name, loop_temperature_setpoint_node_name: plantOut,
    maximum_loop_temperature: celsius(p.loopMaximumTemperature), minimum_loop_temperature: celsius(p.loopMinimumTemperature),
    maximum_loop_flow_rate: p.waterFlow.value, minimum_loop_flow_rate: 0, plant_loop_volume: p.loopVolume.value,
    plant_side_inlet_node_name: plantIn, plant_side_outlet_node_name: plantOut, plant_side_branch_list_name: supplyList,
    demand_side_inlet_node_name: waterIn, demand_side_outlet_node_name: waterOut, demand_side_branch_list_name: demandList,
    pressure_simulation_type: "None", load_distribution_scheme: "SequentialLoad",
  });
  add("Sizing:Plant", {
    plant_or_condenser_loop_name: name, loop_type: "Heating", design_loop_exit_temperature: celsius(p.loopSupplyTemperature),
    loop_design_temperature_difference: p.loopDesignTemperatureDrop.value,
  });
  add("SetpointManager:Scheduled", { control_variable: "Temperature", schedule_name: setpoint, setpoint_node_or_nodelist_name: plantOut });
  add("PlantEquipmentOperationSchemes", {
    control_scheme_1_object_type: "PlantEquipmentOperation:HeatingLoad", control_scheme_1_name: name, control_scheme_1_schedule_name: available,
  });
  add("PlantEquipmentOperation:HeatingLoad", {
    load_range_1_lower_limit: 0, load_range_1_upper_limit: p.districtHeatingCapacity.value, range_1_equipment_list_name: name,
  });
  add("PlantEquipmentList", { equipment: [{ equipment_object_type: family.source, equipment_name: name }] });
  for (const [label, variable] of [["CoilRate", "Heating Coil Heating Rate"], ["FanRate", "Fan Electricity Rate"], ["PumpRate", "Pump Electricity Rate"]] as const) {
    add("Output:Variable", { key_value: name, variable_name: variable, reporting_frequency: "Hourly" }, n(label));
  }
  return { reviewedModelDigest: e.modelDigest, evidenceDigest: payloadDigest(canonicalBytes(e)),
    zoneId: e.thermalZoneId, equipmentId: e.terminal.partId, sourceBoundaryId: e.plantBoundary.partId,
    spaceId: e.spaceId, systemIds: systems, pipeIds: [e.supplyPipeId, e.returnPipeId], equipmentName: name };
}
