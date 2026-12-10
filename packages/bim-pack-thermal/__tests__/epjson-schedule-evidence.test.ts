// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  applyChangeset, asElementId, asRevision, commandSchema, DEFAULT_SETTINGS, planCommit, withUpgradePolicy,
  type Changeset, type ModelState,
} from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { addOnPack, compileModelToEpJson, SPACE_THERMAL_PARAM, validateEpJsonDocument } from "../src";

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
  expect(() => exportTo("thermal.epjson", input)).toThrow(/No writer/);
  const artifact = withPackSet(PackSet.create([addOnPack]), () => exportTo("thermal.epjson", input));
  const raw = new TextDecoder().decode(artifact.bytes);
  const ep = JSON.parse(raw);
  expect(raw).toBe(compiled.jsonText);
  expect(artifact.row.digest).toBe(compiled.digest);
  expect(validateEpJsonDocument(ep).errors).toEqual([]);
  expect(temperatures(ep, "Zone_01_active")).toEqual({ heating: 20.71, cooling: 23.9 });
  expect(temperatures(ep, "Zone_02_idle")).toEqual({ heating: 21.1, cooling: 23.9 });
  expect(temperatures(ep, "Zone_03_upstairs")).toEqual({ heating: 21.1, cooling: 23.9 });
  expect(Object.values(ep.People).map((row: unknown) => (row as Record<string, unknown>).number_of_people_schedule_name)).toEqual(["InternalGains_DesignDay", "InternalGains_DesignDay"]);
  expect(ep["Schedule:Compact"].InternalGains_DesignDay.data).toEqual([
    { field: "Through: 12/31" }, { field: "For: WinterDesignDay" }, { field: "Until: 24:00" }, { field: 0 },
    { field: "For: AllOtherDays" }, { field: "Until: 24:00" }, { field: 1 },
  ]);
  expect(ep["ZoneInfiltration:DesignFlowRate"].Infil_Zone_01_active.schedule_name).toBe("AlwaysOn");
  expect(ep["Schedule:Constant"].AlwaysOn.hourly_value).toBe(1);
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
  expect(compiled.scheduleEvidence).toHaveLength(24);
  expect(artifact.row.counts).toMatchObject({
    scheduleBindings: 19, scheduleOmittedNoConsumer: 5, scheduleNativeSetpoints: 1,
    scheduleDefaultedSetpoints: 5, scheduleMissingSetpointInputs: 5, scheduleUnresolved: 0,
  });
  expect(compiled.scheduleEvidence.some(({ standing }) => standing === "unresolved")).toBe(false);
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
