// SPDX-License-Identifier: Apache-2.0

import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  applyChangeset, asRevision, canonicalBytes, canonicalJson, commandSchema, DEFAULT_SETTINGS, payloadDigest, planCommit, withUpgradePolicy,
  type Changeset, type ModelState, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { compileModelToEpJson, THERMAL_PACK, validateEpJsonDocument, type NativeHotWaterUnitEvidence } from "../src";

beforeAll(installFirstPartyAddOns);

function equipment(plant: boolean): PartTypeDefinition {
  return {
    familyName: plant ? "Synthetic district water boundary" : "Synthetic recirculating water unit heater",
    typeName: plant ? "Hot water boundary with internal circulator" : "Water coil and cycling fan",
    category: "mechanical_equipment",
    geometry: [{ kind: "box", center: [0, 0, 150], size: [400, 400, 300] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    connectors: [
      { id: "supply", label: "Supply", domain: "pipe", systemKind: "hydronic_supply", position: [plant ? 200 : -200, -175, 150],
        direction: [plant ? 1 : -1, 0, 0], shape: "round", diameter: 25.4, flowDirection: plant ? "out" : "in" },
      { id: "return", label: "Return", domain: "pipe", systemKind: "hydronic_return", position: [plant ? 200 : -200, 175, 150],
        direction: [plant ? 1 : -1, 0, 0], shape: "round", diameter: 25.4, flowDirection: plant ? "in" : "out" },
    ],
    typeParams: [], typeValues: {}, instanceParams: [], tagFields: [],
    source: { kind: "builtin", libraryVersion: "synthetic" },
  };
}

function fixture() {
  const initial: ModelState = { modelId: "native-hot-water-proof", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const rows: Changeset[] = [];
  let head = initial;
  function save(raw: unknown) {
    const command = commandSchema.parse(raw);
    const result = withUpgradePolicy(() => true, () => planCommit(head, [], {
      idempotencyKey: `hot-water-${rows.length + 1}`, baseRevision: head.revision,
      actor: { id: "human:reviewer", name: "Reviewer", kind: "human" }, command,
    }, () => "2026-12-01T10:00:00Z", rows));
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    head = result.model;
    rows.push(result.changeset);
  }
  save({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  for (const [partId, typeId, x] of [["boundary", "fixture:boundary", 1000], ["heater", "fixture:terminal", 4000]] as const) {
    save({ type: "place_part", partId, typeId, partType: equipment(partId === "boundary"), levelId: "L1",
      position: { x, y: 1200 }, offsetMm: 200, mark: partId });
  }
  const ends = (partId: string, connectorId: string) => ({ kind: "part", partId, connectorId });
  for (const [name, from, to] of [["supply", "boundary", "heater"], ["return", "heater", "boundary"]]) {
    save({ type: "route_run", idPrefix: name, levelId: "L1", domain: "pipe", size: { shape: "pipe", material: "copper", nominalMm: 25.4 },
      system: { id: `system-${name}`, kind: `hydronic_${name}` }, from: ends(from!, name!), to: ends(to!, name!), points: [] });
  }
  save({ type: "create_space", spaces: [{ spaceId: "room", name: "Synthetic heated room", number: "01", levelId: "L1",
    ceilingHeightMm: 3000, outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }] }] });
  save({ type: "create_zone", zoneId: "heating-zone", name: "Synthetic heated zone", purpose: "thermal", spaceIds: ["room"], servedBy: "heater" });
  const model = rows.reduce((snapshot, row) => applyChangeset(snapshot, row), initial);
  expect(canonicalJson(model)).toBe(canonicalJson(head));

  const q = <K extends string>(kind: K, value: number) => ({ kind, value });
  const temp = (c: number) => q("temperature", c + 273.15);
  const control = q("ratio", 0.85);
  const evidence: NativeHotWaterUnitEvidence = {
    topology: "district-water-unit-heater", modelId: model.modelId, revision: model.revision, modelDigest: payloadDigest(canonicalBytes(model)),
    thermalZoneId: "heating-zone", spaceId: "room", supplyPipeId: "supply-s1", returnPipeId: "return-s1",
    terminal: { partId: "heater", typeId: "fixture:terminal", waterInlet: "supply", waterOutlet: "return",
      airFlow: q("flow_air", 0.21), fanPressure: q("pressure", 110), fanEfficiency: q("ratio", 0.65),
      fanMotorEfficiency: control, motorHeatToAir: q("ratio", 1), coilThermalResistance: q("thermal_resistance", 0.005) },
    plantBoundary: { partId: "boundary", typeId: "fixture:boundary", waterOutlet: "supply", waterInlet: "return",
      districtHeatingCapacity: q("thermal_power", 8000), waterFlow: q("flow_liquid", 0.00013), loopVolume: q("volume", 0.09),
      loopSupplyTemperature: temp(60), loopMinimumTemperature: temp(25), loopMaximumTemperature: temp(80),
      loopDesignTemperatureDrop: q("temperature_delta", 10), pumpHead: q("pressure", 40000), pumpInputPower: q("power_real", 10),
      pumpMotorEfficiency: control, motorHeatToWater: q("ratio", 0) },
    controls: { mode: "heating-only-cycling", heatingSetpoint: temp(21), availability: 1 },
  };
  return { model, evidence };
}
const input = (model: ModelState, opt?: unknown) => ({
  model, project: { id: "synthetic", name: "Synthetic hot water" }, timeStamp: "2026-12-01T10:00:00Z", scope: { kind: "model" as const },
  ...(opt !== undefined ? { options: { nativeHotWaterUnit: opt } } : {}),
});

const exportArtifact = (request: ReturnType<typeof input>) =>
  withPackSet(PackSet.create([THERMAL_PACK]), () => exportTo("thermal.epjson", request));

it("uses the reviewed native supply and return to emit a real one-zone hydronic graph with no ideal-load substitute", () => {
  const { model, evidence } = fixture();
  const ordinary = compileModelToEpJson(model);
  const compiled = compileModelToEpJson(model, { nativeHotWaterUnit: evidence });
  const read = exportArtifact(input(model, evidence));
  expect(ordinary.hvacCoverage.emitted).toEqual({ idealZoneUnits: 1, airLoops: 0, plantLoops: 0, coils: 0 });
  expect(compiled.hvacCoverage.emitted).toEqual({ idealZoneUnits: 0, airLoops: 0, plantLoops: 1, coils: 1 });
  expect(read.row.counts).toMatchObject({ nativeHotWaterUnits: 1, untranslatedMechanicalSystems: 0, untranslatedServingAssignments: 0 });
  expect(read.row.warnings.some((w) => w.includes("ventilation and cooling are not simulated"))).toBe(true);
  expect(new TextDecoder().decode(read.bytes)).toBe(compiled.jsonText);
  expect(compiled.nativeHotWaterUnit).toMatchObject({ reviewedModelDigest: evidence.modelDigest,
    evidenceDigest: payloadDigest(canonicalBytes(evidence)), zoneId: evidence.thermalZoneId,
    equipmentId: evidence.terminal.partId, sourceBoundaryId: evidence.plantBoundary.partId,
    systemIds: ["system-supply", "system-return"], pipeIds: ["supply-s1", "return-s1"] });
  expect(validateEpJsonDocument(compiled.epJson)).toMatchObject({ ok: true, errors: [] });
  expect(payloadDigest(canonicalBytes(model))).toBe(evidence.modelDigest);
  const doc = JSON.parse(new TextDecoder().decode(read.bytes));
  const name = compiled.nativeHotWaterUnit!.equipmentName;
  expect(doc["ZoneHVAC:IdealLoadsAirSystem"]).toBeUndefined();
  expect(doc["ZoneHVAC:UnitHeater"][name]).toMatchObject({ supply_air_fan_name: name, heating_coil_name: name, maximum_supply_air_flow_rate: 0.21 });
  expect(doc["Coil:Heating:Water"][name]).toMatchObject({ u_factor_times_area_value: 200, performance_input_method: "UFactorTimesAreaAndDesignWaterFlowRate", maximum_water_flow_rate: 0.00013 });
  expect(doc["DistrictHeating:Water"][name].nominal_capacity).toBe(8000);
  expect(doc["Pump:ConstantSpeed"][name].design_pump_head).toBe(40000);
  expect(doc["ThermostatSetpoint:SingleHeating"][name].setpoint_temperature_schedule_name).toBe(`${name}_RoomSetpoint`);
  expect(doc["Schedule:Constant"][`${name}_RoomSetpoint`].hourly_value).toBe(21);
});

it("refuses stale, unsupported or physically incomplete native requests without falling back to ideal equipment", () => {
  const { model, evidence } = fixture();
  const check = (changed: unknown) => exportArtifact(input(model, changed));
  for (const [request, expected] of [
    [{ ...evidence, revision: model.revision + 1 }, /exact saved model/],
    [{ ...evidence, modelDigest: `sha256:${"f".repeat(64)}` }, /exact saved model/],
    [{ ...evidence, topology: "refrigerant" }, /data are missing or unsupported/],
    [{ ...evidence, supplyPipeId: evidence.returnPipeId }, /closed hydronic pair/],
    [{ ...evidence, returnPipeId: "missing" }, /one unbranched native pipe/],
    [{ ...evidence, terminal: { ...evidence.terminal, coilThermalResistance: undefined } }, /terminal.coilThermalResistance/],
    [{ ...evidence, terminal: { ...evidence.terminal, airFlow: { kind: "flow_liquid", value: 0.21 } } }, /terminal.airFlow.kind/],
    [{ ...evidence, terminal: { ...evidence.terminal, typeId: evidence.plantBoundary.typeId } }, /exact native type/],
    [{ ...evidence, controls: { ...evidence.controls, mode: "cooling" } }, /controls.mode/],
  ] as const) {
    expect(() => check(request)).toThrow(expected);
    expect(() => check(request)).toThrow(/No ideal-load substitute was produced/);
  }
  expect(() => exportArtifact(input(model, null))).toThrow(/No ideal-load substitute/);
  const pipe = model.elements[evidence.supplyPipeId];
  if (pipe?.kind !== "run_segment") throw new Error("Missing synthetic supply pipe");
  const damaged = { ...model, elements: { ...model.elements, [pipe.id]: { ...pipe, links: { ...pipe.links, start: undefined } } } };
  expect(() => exportArtifact(input(damaged, {
    ...evidence, modelDigest: payloadDigest(canonicalBytes(damaged)),
  }))).toThrow(/reciprocally/);
  expect(() => compileModelToEpJson(model, { nativeHotWaterUnit: evidence, runWeatherFilePeriod: true })).toThrow(/design-day input/);
});
