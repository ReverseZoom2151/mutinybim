// SPDX-License-Identifier: Apache-2.0

import type { ElementId } from "@permitzip/bim-kernel";
import type { LoadAssumptionSource, ResolvedSpaceInternalLoads, SpaceSetpointInput } from "../internal-loads";

export type EpJsonSchedulePurpose = "heating_setpoint" | "cooling_setpoint" | "thermostat_control" |
  "people_fraction" | "people_activity" | "lighting_fraction" | "equipment_fraction" | "infiltration_fraction";

type Source =
  | { readonly kind: "space_field"; readonly field: string; readonly unusableFields: readonly string[] }
  | { readonly kind: "compile_option" | "built_in_setpoint"; readonly option: "heatingSetpointC" | "coolingSetpointC";
      readonly nativeInput: "missing" | "unusable"; readonly supportedFields: readonly string[]; readonly unusableFields: readonly string[] }
  | { readonly kind: "built_in_policy"; readonly nativeSchedule: "not_supported" }
  | { readonly kind: "no_consumer"; readonly resolvedQuantity: number; readonly loadSource: LoadAssumptionSource };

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
type ZoneInputs = {
  readonly spaceId: ElementId;
  readonly zoneName: string;
  readonly dualSetpointName: string;
  readonly loads: ResolvedSpaceInternalLoads;
};

const policy = { kind: "built_in_policy", nativeSchedule: "not_supported" } as const;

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
  zones: readonly ZoneInputs[],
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
    } else if (standing === "omitted_no_consumer") counts.scheduleOmittedNoConsumer++;
    else counts.scheduleUnresolved++;
    if ("nativeInput" in source && source.nativeInput === "missing") counts.scheduleMissingSetpointInputs++;
    if ("unusableFields" in source && source.unusableFields.length > 0) counts.scheduleUnusableSetpointInputs++;
  }
  return counts;
}

export function epJsonScheduleWarnings(evidence: readonly EpJsonScheduleEvidence[]): string[] {
  const { scheduleMissingWithBuiltInDefault: missing, scheduleUnusableSetpointInputs: unusable,
    scheduleBuiltInProfiles: policyUses, scheduleUnresolved: unresolved } = countEpJsonScheduleEvidence(evidence);
  return [
    ...(missing ? [`Used default thermostat temperatures for ${missing} setpoint(s) with no saved space value.`] : []),
    ...(unusable ? [`Ignored unreadable saved temperature fields for ${unusable} setpoint(s). Used the next valid value or the existing fallback.`] : []),
    ...(policyUses ? [`Used built-in design-day profiles for ${policyUses} gains or infiltration schedule binding(s). No authored time profiles were applied.`] : []),
    ...(unresolved ? [`${unresolved} EnergyPlus schedule binding(s) could not be matched to the emitted file.`] : []),
  ];
}
