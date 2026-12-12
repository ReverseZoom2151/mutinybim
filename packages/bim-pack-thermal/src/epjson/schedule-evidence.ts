// SPDX-License-Identifier: Apache-2.0

import type { ElementId, ModelState } from "@permitzip/bim-kernel";
import type { LoadAssumptionSource, ResolvedSpaceInternalLoads, SpaceSetpointInput } from "../internal-loads";
import type { HvacTopologySummary } from "./hvac-topology";

export type EpJsonSchedulePurpose = "heating_setpoint" | "cooling_setpoint" | "thermostat_control" |
  "people_fraction" | "people_activity" | "lighting_fraction" | "equipment_fraction" | "infiltration_fraction" |
  "hvac_availability";

type Source =
  | { readonly kind: "space_field"; readonly field: string; readonly unusableFields: readonly string[] }
  | { readonly kind: "compile_option" | "built_in_setpoint"; readonly option: "heatingSetpointC" | "coolingSetpointC";
      readonly nativeInput: "missing" | "unusable"; readonly supportedFields: readonly string[]; readonly unusableFields: readonly string[] }
  | { readonly kind: "built_in_policy"; readonly nativeSchedule: "not_supported" }
  | { readonly kind: "no_consumer"; readonly resolvedQuantity: number; readonly loadSource: LoadAssumptionSource }
  /** The serving equipment's type names a model operating schedule, compiled into the file. */
  | { readonly kind: "operating_schedule"; readonly key: string; readonly equipmentId: ElementId }
  /** The serving equipment's type names an operating schedule the model does not have; the equipment runs always on. */
  | { readonly kind: "missing_operating_schedule"; readonly key: string; readonly equipmentId: ElementId }
  /** The serving equipment's type names no operating schedule; the equipment runs always on. */
  | { readonly kind: "equipment_always_on"; readonly equipmentId: ElementId };

type Binding = { readonly objectType: string; readonly objectName: string; readonly field: string };
type Schedule =
  | { readonly type: "Schedule:Constant"; readonly name: string; readonly limits: string; readonly value: number }
  | { readonly type: "Schedule:Compact"; readonly name: string; readonly limits: string; readonly fields: readonly (string | number)[] };

export interface EpJsonScheduleEvidence {
  readonly spaceId: ElementId;
  readonly zoneName: string;
  readonly purpose: EpJsonSchedulePurpose;
  readonly source: Source;
  readonly standing: "bound" | "omitted_no_consumer" | "unresolved";
  readonly binding: Binding;
  readonly schedule?: Schedule;
}

type Row = Record<string, unknown>;
export type ZoneScheduleInputs = {
  readonly spaceId: ElementId;
  readonly zoneName: string;
  readonly dualSetpointName: string;
  readonly loads: ResolvedSpaceInternalLoads;
};

const policy = { kind: "built_in_policy", nativeSchedule: "not_supported" } as const;
/** The compiler's always-on fallback when equipment names no operating schedule. */
const ALWAYS_ON = "AlwaysOn";

function row(doc: Row, type: string, name: string): Row | undefined {
  const section = doc[type];
  if (!section || typeof section !== "object" || !Object.hasOwn(section, name)) return undefined;
  const value = (section as Row)[name];
  return value && typeof value === "object" && !Array.isArray(value) ? value as Row : undefined;
}

function schedule(doc: Row, name: string): Schedule | undefined {
  const constant = row(doc, "Schedule:Constant", name);
  const compact = row(doc, "Schedule:Compact", name);
  if (constant && !compact && typeof constant.schedule_type_limits_name === "string" &&
    row(doc, "ScheduleTypeLimits", constant.schedule_type_limits_name) &&
    typeof constant.hourly_value === "number" && Number.isFinite(constant.hourly_value)) {
    return { type: "Schedule:Constant", name, limits: constant.schedule_type_limits_name, value: constant.hourly_value };
  }
  if (compact && !constant && typeof compact.schedule_type_limits_name === "string" &&
    row(doc, "ScheduleTypeLimits", compact.schedule_type_limits_name) && Array.isArray(compact.data)) {
    const fields: (string | number)[] = [];
    for (const cell of compact.data as readonly (Row | null)[]) {
      const field = cell?.field;
      if (typeof field !== "string" && (typeof field !== "number" || !Number.isFinite(field))) return undefined;
      fields.push(field);
    }
    return { type: "Schedule:Compact", name, limits: compact.schedule_type_limits_name, fields };
  }
  return undefined;
}

function setpointSource(input: SpaceSetpointInput, option: "heatingSetpointC" | "coolingSetpointC", global: number | undefined): Source {
  return input.selected
    ? { kind: "space_field", field: input.selected.field, unusableFields: input.unusableFields }
    : { kind: global === undefined ? "built_in_setpoint" : "compile_option", option,
        nativeInput: input.unusableFields.length ? "unusable" : "missing", supportedFields: input.supportedFields,
        unusableFields: input.unusableFields };
}

function loadSource(quantity: number, source: LoadAssumptionSource): Source {
  return quantity > 0 ? policy : { kind: "no_consumer", resolvedQuantity: quantity, loadSource: source };
}

/** Follow actual emitted owner fields and schedule objects. Source choices are retained at native input resolution. */
export function traceEpJsonZoneSchedules(
  epJson: Row,
  zones: readonly ZoneScheduleInputs[],
  options: { readonly heatingSetpointC?: number; readonly coolingSetpointC?: number },
): EpJsonScheduleEvidence[] {
  return zones.flatMap(({ spaceId, zoneName, dualSetpointName, loads }) => {
    const thermostat = row(epJson, "ZoneControl:Thermostat", `Thermostat_${zoneName}`);
    const exactThermostat = thermostat?.zone_or_zonelist_name === zoneName &&
      thermostat.control_1_object_type === "ThermostatSetpoint:DualSetpoint" && thermostat.control_1_name === dualSetpointName;
    const collect = (purpose: EpJsonSchedulePurpose, source: Source, objectType: string, objectName: string, field: string): EpJsonScheduleEvidence => {
      const binding = { objectType, objectName, field };
      const owner = row(epJson, objectType, objectName);
      const ref = owner?.[field];
      const found = typeof ref === "string" ? schedule(epJson, ref) : undefined;
      const thermostatPurpose = purpose === "heating_setpoint" || purpose === "cooling_setpoint" || purpose === "thermostat_control";
      const namesMatch = thermostatPurpose ? exactThermostat : owner?.zone_or_zonelist_or_space_or_spacelist_name === zoneName;
      return { spaceId, zoneName, purpose, source, binding,
        standing: source.kind === "no_consumer" ? !owner ? "omitted_no_consumer" : "unresolved" : found && namesMatch ? "bound" : "unresolved",
        ...(found ? { schedule: found } : {}) };
    };
    return [
      collect("heating_setpoint", setpointSource(loads.setpointInputs.heating, "heatingSetpointC", options.heatingSetpointC),
        "ThermostatSetpoint:DualSetpoint", dualSetpointName, "heating_setpoint_temperature_schedule_name"),
      collect("cooling_setpoint", setpointSource(loads.setpointInputs.cooling, "coolingSetpointC", options.coolingSetpointC),
        "ThermostatSetpoint:DualSetpoint", dualSetpointName, "cooling_setpoint_temperature_schedule_name"),
      collect("thermostat_control", policy, "ZoneControl:Thermostat", `Thermostat_${zoneName}`, "control_type_schedule_name"),
      collect("people_fraction", loadSource(loads.occupants, loads.sources.occupants), "People", `People_${zoneName}`, "number_of_people_schedule_name"),
      collect("people_activity", loadSource(loads.occupants, loads.sources.occupants), "People", `People_${zoneName}`, "activity_level_schedule_name"),
      collect("lighting_fraction", loadSource(loads.lightingW, loads.sources.lighting), "Lights", `Lights_${zoneName}`, "schedule_name"),
      collect("equipment_fraction", loadSource(loads.equipmentW, loads.sources.equipment), "ElectricEquipment", `Equip_${zoneName}`, "schedule_name"),
      collect("infiltration_fraction", loadSource(loads.infiltrationAch, loads.sources.infiltration),
        "ZoneInfiltration:DesignFlowRate", `Infil_${zoneName}`, "schedule_name"),
    ];
  });
}

function scheduleKeyOf(model: ModelState, equipmentId: ElementId): string | undefined {
  const part = model.elements[equipmentId];
  if (part?.kind !== "part") return undefined;
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return undefined;
  const key = type.definition.scheduleKey;
  return typeof key === "string" && key.length > 0 ? key : undefined;
}

/**
 * Per-space operating-schedule evidence for the detailed HVAC topology (`hvacMode: "auto" | "detailed"`).
 * For each zone served by modeled equipment, follows the zone's equipment list to the primary
 * equipment (through an air distribution unit to its terminal) and reads the emitted
 * `availability_schedule_name`. The source is the serving equipment type's `scheduleKey`,
 * checked against the topology's `compiledScheduleNames`. Zones on the ideal-loads fallback
 * have no availability schedule and are not listed.
 */
export function traceHvacOperatingSchedules(
  epJson: Row,
  summary: HvacTopologySummary,
  model: ModelState,
): EpJsonScheduleEvidence[] {
  const compiled = new Set(summary.compiledScheduleNames);
  const out: EpJsonScheduleEvidence[] = [];
  for (const z of summary.zoneEquipments) {
    if (z.equipmentKind === "ideal_loads") continue;
    const airLoop = z.airLoopName ? summary.airLoops.find((l) => l.name === z.airLoopName) : undefined;
    const equipmentId = airLoop?.equipmentId ?? z.equipmentId;
    if (!equipmentId) continue;
    const key = scheduleKeyOf(model, equipmentId);
    // The DOAS unit, when present, is listed first; the primary equipment follows it.
    const conn = row(epJson, "ZoneHVAC:EquipmentConnections", `EquipConn_${z.zoneName}`);
    const listName = conn?.zone_name === z.zoneName ? conn.zone_conditioning_equipment_list_name : undefined;
    const list = typeof listName === "string" ? row(epJson, "ZoneHVAC:EquipmentList", listName) : undefined;
    const entries = Array.isArray(list?.equipment) ? (list.equipment as readonly (Row | null)[]) : [];
    const entry = entries[z.doasAirLoopName ? 1 : 0] ?? undefined;
    let objectType = typeof entry?.zone_equipment_object_type === "string" ? entry.zone_equipment_object_type : "ZoneHVAC:EquipmentList";
    let objectName = typeof entry?.zone_equipment_name === "string" ? entry.zone_equipment_name : String(listName ?? `EquipList_${z.zoneName}`);
    if (objectType === "ZoneHVAC:AirDistributionUnit") {
      const adu = row(epJson, objectType, objectName);
      if (typeof adu?.air_terminal_object_type === "string" && typeof adu.air_terminal_name === "string") {
        objectType = adu.air_terminal_object_type;
        objectName = adu.air_terminal_name;
      }
    }
    const field = "availability_schedule_name";
    const ref = row(epJson, objectType, objectName)?.[field];
    const found = typeof ref === "string" ? schedule(epJson, ref) : undefined;
    const fromKey = key !== undefined && found !== undefined && compiled.has(found.name);
    const source: Source = key === undefined
      ? { kind: "equipment_always_on", equipmentId }
      : fromKey ? { kind: "operating_schedule", key, equipmentId } : { kind: "missing_operating_schedule", key, equipmentId };
    const expected = fromKey || (source.kind !== "operating_schedule" && found?.name === ALWAYS_ON);
    out.push({
      spaceId: z.spaceId, zoneName: z.zoneName, purpose: "hvac_availability", source,
      binding: { objectType, objectName, field },
      standing: found && expected ? "bound" : "unresolved",
      ...(found ? { schedule: found } : {}),
    });
  }
  return out;
}

export function countEpJsonScheduleEvidence(evidence: readonly EpJsonScheduleEvidence[]) {
  const counts = {
    scheduleBindings: 0,
    scheduleNativeSetpoints: 0,
    scheduleCompileOptionSetpoints: 0,
    scheduleDefaultedSetpoints: 0,
    scheduleMissingSetpointInputs: 0,
    scheduleUnusableSetpointInputs: 0,
    scheduleMissingWithBuiltInDefault: 0,
    scheduleBuiltInProfiles: 0,
    scheduleOmittedNoConsumer: 0,
    scheduleOperatingSchedules: 0,
    scheduleEquipmentAlwaysOn: 0,
    scheduleMissingOperatingSchedules: 0,
    scheduleUnresolved: 0,
  };
  for (const { source, standing, purpose } of evidence) {
    if (standing === "bound") {
      counts.scheduleBindings++;
      if (source.kind === "space_field") counts.scheduleNativeSetpoints++;
      else if (source.kind === "compile_option") counts.scheduleCompileOptionSetpoints++;
      else if (source.kind === "built_in_setpoint") {
        counts.scheduleDefaultedSetpoints++;
        if (source.nativeInput === "missing") counts.scheduleMissingWithBuiltInDefault++;
      } else if (source.kind === "built_in_policy" && purpose !== "thermostat_control") counts.scheduleBuiltInProfiles++;
      else if (source.kind === "operating_schedule") counts.scheduleOperatingSchedules++;
      else if (source.kind === "equipment_always_on") counts.scheduleEquipmentAlwaysOn++;
      else if (source.kind === "missing_operating_schedule") counts.scheduleMissingOperatingSchedules++;
    } else if (standing === "omitted_no_consumer") counts.scheduleOmittedNoConsumer++;
    else counts.scheduleUnresolved++;
    if ("nativeInput" in source && source.nativeInput === "missing") counts.scheduleMissingSetpointInputs++;
    if ("unusableFields" in source && source.unusableFields.length > 0) counts.scheduleUnusableSetpointInputs++;
  }
  return counts;
}

export function epJsonScheduleWarnings(evidence: readonly EpJsonScheduleEvidence[]): string[] {
  const { scheduleMissingWithBuiltInDefault: missing, scheduleUnusableSetpointInputs: unusable,
    scheduleBuiltInProfiles: policyUses, scheduleUnresolved: unresolved,
    scheduleMissingOperatingSchedules: missingOps, scheduleEquipmentAlwaysOn: alwaysOn } = countEpJsonScheduleEvidence(evidence);
  return [
    ...(missing ? [`Used default thermostat temperatures for ${missing} setpoint(s) with no saved space value.`] : []),
    ...(unusable ? [`Ignored unreadable saved temperature fields for ${unusable} setpoint(s). Used the next valid value or the existing fallback.`] : []),
    ...(policyUses ? [`Used built-in design-day profiles for ${policyUses} gains or infiltration schedule binding(s). No authored time profiles were applied.`] : []),
    ...(missingOps ? [`HVAC equipment serving ${missingOps} zone(s) names an operating schedule the model does not have, so it runs always on. Save the schedule or fix the equipment type's schedule key.`] : []),
    ...(alwaysOn ? [`HVAC equipment serving ${alwaysOn} zone(s) names no operating schedule, so it runs always on. Give the equipment type a schedule key to model its hours.`] : []),
    ...(unresolved ? [`${unresolved} EnergyPlus schedule binding(s) could not be matched to the emitted file.`] : []),
  ];
}
