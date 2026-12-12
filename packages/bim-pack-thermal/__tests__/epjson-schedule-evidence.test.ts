// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  applyChangeset, asElementId, asRevision, commandSchema, DEFAULT_SETTINGS, ORGANIZATION_PARTITION, planCommit, withUpgradePolicy,
  type BimElement, type Changeset, type ModelState, type OperatingSchedule, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { compileModelToEpJson, SPACE_THERMAL_PARAM, THERMAL_PACK, validateEpJsonDocument } from "../src";

beforeAll(installFirstPartyAddOns);

function savedFixture(): ModelState {
  const initial: ModelState = { modelId: "schedule-source-fixture", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const log: Changeset[] = [];
  let head = initial;
  const save = (raw: unknown) => {
    const command = commandSchema.parse(raw);
    const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
      idempotencyKey: `schedule-source-${log.length + 1}`, baseRevision: head.revision, actor: { id: "reviewer", name: "Reviewer", kind: "human" }, command,
    }, () => "2026-12-01T10:00:00Z", log));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    head = result.model;
    log.push(result.changeset);
  };
  const rectangle = (x: number) => [{ x, y: 0 }, { x: x + 4000, y: 0 }, { x: x + 4000, y: 3000 }, { x, y: 3000 }];
  save({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  save({ type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 3200 });
  save({ type: "create_space", spaces: [
    { spaceId: "active", number: "01", name: "Active", levelId: "L1", ceilingHeightMm: 3000, outline: rectangle(0), occupants: 4 },
    { spaceId: "idle", number: "02", name: "Idle", levelId: "L1", ceilingHeightMm: 3000, outline: rectangle(5000), occupants: 0 },
    { spaceId: "upstairs", number: "03", name: "Upstairs", levelId: "L2", ceilingHeightMm: 2900, outline: rectangle(0), occupants: 2 },
  ] });
  save({ type: "set_element_values", elementIds: ["active"], values: {
    [SPACE_THERMAL_PARAM.heatingSetpointC]: 20.714, [SPACE_THERMAL_PARAM.infiltrationAch]: 0.4,
  } });
  save({ type: "set_element_values", elementIds: ["idle"], values: {
    [SPACE_THERMAL_PARAM.lightingWPerM2]: 0, [SPACE_THERMAL_PARAM.plugLoadWPerM2]: 0, [SPACE_THERMAL_PARAM.infiltrationAch]: 0,
  } });
  const retained = log.reduce((model, changeset) => applyChangeset(model, changeset), initial);
  expect(retained).toEqual(head);
  return retained;
}

const traceRow = (compiled: ReturnType<typeof compileModelToEpJson>, id: string, purpose: string) =>
  compiled.scheduleEvidence.find((row) => row.spaceId === id && row.purpose === purpose);

/** Independent raw JSON witness: reads the thermostat's actual object reference, not the trace or the compiler's name map. */
function temperatures(ep: Record<string, Record<string, Record<string, unknown>>>, zone: string) {
  const control = Object.values(ep["ZoneControl:Thermostat"] ?? {}).find((row) => row.zone_or_zonelist_name === zone);
  expect(control?.control_1_object_type).toBe("ThermostatSetpoint:DualSetpoint");
  const pair = ep["ThermostatSetpoint:DualSetpoint"]?.[String(control?.control_1_name)];
  expect(pair).toBeDefined();
  const schedules = ep["Schedule:Constant"]!;
  const heating = schedules[String(pair?.heating_setpoint_temperature_schedule_name)];
  const cooling = schedules[String(pair?.cooling_setpoint_temperature_schedule_name)];
  expect([heating?.schedule_type_limits_name, cooling?.schedule_type_limits_name]).toEqual(["Temperature", "Temperature"]);
  return { heating: heating?.hourly_value, cooling: cooling?.hourly_value };
}

it("witnesses exact saved fields, fallback setpoints, built-in profiles and intentionally absent consumers from a native exported file", () => {
  const model = savedFixture();
  const compiled = compileModelToEpJson(model);
  const input = {
    model, project: { id: "synthetic", name: "Schedule witness" }, timeStamp: "2026-12-01T10:00:00Z", scope: { kind: "model" },
  } as const;
  const artifact = withPackSet(PackSet.create([THERMAL_PACK]), () => exportTo("thermal.epjson", input));
  const raw = new TextDecoder().decode(artifact.bytes);
  const ep = JSON.parse(raw);
  expect(raw).toBe(compiled.jsonText);
  expect(validateEpJsonDocument(ep).errors).toEqual([]);
  expect(temperatures(ep, "Zone_01_active")).toEqual({ heating: 20.71, cooling: 23.9 });
  expect(temperatures(ep, "Zone_02_idle")).toEqual({ heating: 21.1, cooling: 23.9 });
  expect(temperatures(ep, "Zone_03_upstairs")).toEqual({ heating: 21.1, cooling: 23.9 });
  expect(ep["ZoneInfiltration:DesignFlowRate"].Infil_Zone_01_active.schedule_name).toBe("AlwaysOn");
  expect(traceRow(compiled, "active", "heating_setpoint")).toMatchObject({
    source: { kind: "space_field", field: "mechanical.heating_setpoint_c" }, standing: "bound",
    binding: { objectType: "ThermostatSetpoint:DualSetpoint", objectName: "DualSetpoint_Zone_01_active", field: "heating_setpoint_temperature_schedule_name" },
    schedule: { type: "Schedule:Constant", name: "HeatingSetpoint_Zone_01_active", value: 20.71 },
  });
  expect(traceRow(compiled, "active", "cooling_setpoint")).toMatchObject({
    source: { kind: "built_in_setpoint", nativeInput: "missing" }, schedule: { name: "CoolingSetpoint", value: 23.9 },
  });
  expect(traceRow(compiled, "active", "people_fraction")).toMatchObject({
    source: { kind: "built_in_policy", nativeSchedule: "not_supported" }, schedule: { name: "InternalGains_DesignDay" },
  });
  for (const purpose of ["people_fraction", "people_activity", "lighting_fraction", "equipment_fraction", "infiltration_fraction"]) {
    expect(traceRow(compiled, "idle", purpose)).toMatchObject({
      source: { kind: "no_consumer", resolvedQuantity: 0, loadSource: "authored" }, standing: "omitted_no_consumer",
    });
  }
  // Ideal-loads export: no HVAC operating-schedule rows.
  expect(compiled.scheduleEvidence.filter((r) => r.purpose === "hvac_availability")).toEqual([]);
  expect(compiled.scheduleEvidence).toHaveLength(24);
  expect(artifact.row.counts).toMatchObject({
    scheduleBindings: 19, scheduleOmittedNoConsumer: 5, scheduleNativeSetpoints: 1,
    scheduleDefaultedSetpoints: 5, scheduleMissingSetpointInputs: 5, scheduleUnresolved: 0,
  });
  expect(artifact.row.warnings).toEqual(expect.arrayContaining([
    "Used default thermostat temperatures for 5 setpoint(s) with no saved space value.",
    expect.stringMatching(/No authored time profiles were applied/),
  ]));
});

it("distinguishes an unreadable saved field, a finite legacy alias, authored zero, and globally supplied options without changing their precedence", () => {
  const model = savedFixture();
  const idle = model.elements.idle;
  if (idle?.kind !== "space") throw new Error("Missing synthetic idle room");
  // Legacy snapshot values can be present without being usable numeric temperatures.
  const legacy: ModelState = { ...model, elements: { ...model.elements, idle: { ...idle, values: { ...idle.values,
    [SPACE_THERMAL_PARAM.heatingSetpointC]: "not a temperature", "thermal.heating_setpoint_c": 0,
    [SPACE_THERMAL_PARAM.coolingSetpointC]: "not a temperature",
  } } } };
  const compile = compileModelToEpJson(legacy, { heatingSetpointC: 19, coolingSetpointC: 25.234 });
  const ep = JSON.parse(compile.jsonText);
  expect(temperatures(ep, "Zone_02_idle")).toEqual({ heating: 0, cooling: 25.23 });
  expect(temperatures(ep, "Zone_03_upstairs")).toEqual({ heating: 19, cooling: 25.23 });
  expect(traceRow(compile, "idle", "heating_setpoint")).toMatchObject({
    source: { kind: "space_field", field: "thermal.heating_setpoint_c", unusableFields: ["mechanical.heating_setpoint_c"] },
    schedule: { value: 0 },
  });
  expect(traceRow(compile, "idle", "cooling_setpoint")).toMatchObject({
    source: { kind: "compile_option", option: "coolingSetpointC", nativeInput: "unusable", unusableFields: ["mechanical.cooling_setpoint_c"] },
    schedule: { value: 25.23 },
  });
  expect(traceRow(compile, "upstairs", "heating_setpoint")).toMatchObject({ source: { kind: "compile_option", nativeInput: "missing" } });
  expect(compile.warnings).toContain("Ignored unreadable saved temperature fields for 2 setpoint(s). Used the next valid value or the existing fallback.");
  const level = compileModelToEpJson(legacy, { levelId: asElementId("L2") });
  expect(level.scheduleEvidence).toHaveLength(8);
  expect(level.scheduleEvidence.every(({ spaceId }) => spaceId === "upstairs")).toBe(true);
});

// ---------------------------------------------------------------- detailed HVAC: per-space operating schedules

const officeHours: OperatingSchedule = {
  id: "Office_Hours",
  name: "Office HVAC hours",
  valueType: "on_off",
  rules: [
    { dayTypes: ["weekday"], periods: [{ untilHour: 7, value: 0 }, { untilHour: 19, value: 1 }, { untilHour: 24, value: 0 }] },
    { dayTypes: ["all_other_days"], periods: [{ untilHour: 24, value: 0 }] },
  ],
};

function partType(id: string, familyName: string, typeName: string, scheduleKey?: string): BimElement {
  const definition: PartTypeDefinition = {
    familyName, typeName, category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
    geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1.0" },
    ...(scheduleKey ? { scheduleKey } : {}),
  };
  return { id: asElementId(id), kind: "part_type", version: 1, authoredRev: {}, definition } as BimElement;
}

function unit(id: string, typeId: string, levelId: string, mark: string, spaceId: string): BimElement {
  return { id: asElementId(id), kind: "part", version: 1, authoredRev: {}, typeId: asElementId(typeId), levelId: asElementId(levelId),
    position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, mark, values: { space_id: spaceId } } as BimElement;
}

function withZoneUnits(model: ModelState, schedule: OperatingSchedule | null): ModelState {
  const extras: BimElement[] = [
    partType("pt-fcu", "Four-Pipe Fan Coil Unit", "FCU-4P-600", "Office_Hours"),
    partType("pt-pthp", "Packaged Terminal Heat Pump", "PTHP-12K"),
    unit("fcu-1", "pt-fcu", "L1", "FCU-1", "active"),
    unit("pthp-1", "pt-pthp", "L1", "PTHP-1", "idle"),
    ...(schedule ? [{ id: asElementId("org-sched-office"), kind: "organization", version: 1, authoredRev: {}, partition: ORGANIZATION_PARTITION,
      entry: { type: "operating_schedule", schedule } } as BimElement] : []),
  ];
  return { ...model, elements: { ...model.elements, ...Object.fromEntries(extras.map((e) => [e.id, e])) } };
}

it("records each served space's HVAC operating schedule on the detailed topology, from the equipment's saved schedule to the emitted file", () => {
  const compiled = compileModelToEpJson(withZoneUnits(savedFixture(), officeHours), { hvacMode: "detailed" });
  const ep = compiled.epJson as Record<string, Record<string, Record<string, unknown>>>;
  expect(validateEpJsonDocument(ep).errors).toEqual([]);
  expect(compiled.hvacTopology?.compiledScheduleNames).toContain("Office_Hours");
  // Independent witness: the fan coil's own availability field names the compiled office-hours schedule.
  const fcu = Object.values(ep["ZoneHVAC:FourPipeFanCoil"] ?? {});
  expect(fcu.map((u) => u.availability_schedule_name)).toEqual(["Office_Hours"]);
  expect(ep["Schedule:Compact"]?.Office_Hours).toBeDefined();
  expect(traceRow(compiled, "active", "hvac_availability")).toMatchObject({
    source: { kind: "operating_schedule", key: "Office_Hours", equipmentId: "fcu-1" }, standing: "bound",
    binding: { objectType: "ZoneHVAC:FourPipeFanCoil", field: "availability_schedule_name" },
    schedule: { type: "Schedule:Compact", name: "Office_Hours" },
  });
  expect(traceRow(compiled, "idle", "hvac_availability")).toMatchObject({
    source: { kind: "equipment_always_on", equipmentId: "pthp-1" }, standing: "bound",
    binding: { objectType: "ZoneHVAC:PackagedTerminalHeatPump", field: "availability_schedule_name" },
    schedule: { type: "Schedule:Constant", name: "AlwaysOn", value: 1 },
  });
  // The upstairs room has no modeled equipment and falls back to ideal loads: no operating-schedule row.
  expect(traceRow(compiled, "upstairs", "hvac_availability")).toBeUndefined();
  expect(compiled.warnings).toContain("HVAC equipment serving 1 zone(s) names no operating schedule, so it runs always on. Give the equipment type a schedule key to model its hours.");
  expect(compiled.scheduleEvidence.some(({ standing }) => standing === "unresolved")).toBe(false);
});

it("flags equipment that names an operating schedule the model does not have instead of reporting it as scheduled", () => {
  const compiled = compileModelToEpJson(withZoneUnits(savedFixture(), null), { hvacMode: "detailed" });
  expect(compiled.hvacTopology?.compiledScheduleNames).not.toContain("Office_Hours");
  expect(traceRow(compiled, "active", "hvac_availability")).toMatchObject({
    source: { kind: "missing_operating_schedule", key: "Office_Hours", equipmentId: "fcu-1" }, standing: "bound",
    schedule: { name: "AlwaysOn" },
  });
  expect(compiled.warnings).toContain("HVAC equipment serving 1 zone(s) names an operating schedule the model does not have, so it runs always on. Save the schedule or fix the equipment type's schedule key.");
});
