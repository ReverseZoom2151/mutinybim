// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Tests for live Sheet M-301 HVAC Loads and Psychrometric Coil block tables (#307).
 */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import {
  asElementId,
  buildSheetSceneFor,
  sceneToSvg,
  asRevision,
  DEFAULT_SETTINGS,
  executeCommand,
  withUpgradePolicy,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  HVAC_LOADS_TABLE_KIND,
  PSYCHROMETRIC_COIL_TABLE_KIND,
  renderHvacLoadsTable,
  renderPsychrometricCoilTable,
  THERMAL_BLOCK_TABLES,
} from "../src/blocks/thermal-loads-table";

function makeModelWithLoads(): ModelState {
  let model: ModelState = { modelId: "m-sheet-307", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const apply = (cmd: Parameters<typeof executeCommand>[1]) => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
    if (!res.ok) throw new Error(res.error.message);
    model = res.model;
  };
  apply({ type: "create_level", levelId: asElementId("L1"), name: "Level 1", elevationMm: 0 });
  apply({
    type: "set_site_location",
    location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, elevationMm: 49987.2, timeZoneOffsetHours: -5, label: "Richmond, VA" },
    climate: { climateZone: "4A", stationId: "KRIC" },
    designConditions: [
      { id: "summer-db", label: "Summer 0.4% RTU DB", season: "summer", basis: "cooling_dry_bulb", dryBulbC: 35, wetBulbC: 24.4, month: 7, day: 21 },
      { id: "summer-doas", label: "Summer 0.4% DOAS Enthalpy", season: "summer", basis: "peak_enthalpy", dryBulbC: 32.2, enthalpyKJPerKg: 92, month: 7, day: 21 },
      { id: "winter-db", label: "Winter 99.6% Heating", season: "winter", basis: "heating_dry_bulb", dryBulbC: -10, month: 1, day: 21 },
    ],
  });
  apply({
    type: "create_space",
    spaces: [
      {
        spaceId: asElementId("sp-104"),
        levelId: asElementId("L1"),
        number: "104",
        name: "DESIGN STUDIO",
        ceilingHeightMm: 3353,
        outline: [
          { x: 0, y: 0 },
          { x: 8000, y: 0 },
          { x: 8000, y: 4000 },
          { x: 4000, y: 4000 },
          { x: 4000, y: 8000 },
          { x: 0, y: 8000 },
        ],
      },
    ],
  });
  apply({
    type: "create_load",
    loads: [
      {
        id: asElementId("lp-104"),
        anchor: { kind: "space", id: asElementId("sp-104") },
        basis: "calc",
        source: { kind: "calc", ref: "thermal:test:1" },
        values: {
          cfm: 640,
          custom: [
            { name: "hvac.cooling_sensible", value: 4220, unit: "W", add: "sum" },
            { name: "hvac.cooling_latent", value: 1172, unit: "W", add: "sum" },
            { name: "hvac.cooling_total", value: 5392, unit: "W", add: "sum" },
            { name: "hvac.heating_total", value: 4513, unit: "W", add: "sum" },
            { name: "hvac.supply_airflow", value: 0.302, unit: "m3/s", add: "sum" },
          ],
        },
      },
    ],
  });
  return model;
}

describe("Sheet M-301 HVAC Loads & Psychrometric Coil block tables (#307)", () => {
  it("exports both block table definitions with canonical kinds", () => {
    expect(THERMAL_BLOCK_TABLES.map((t) => t.kind)).toEqual([HVAC_LOADS_TABLE_KIND, PSYCHROMETRIC_COIL_TABLE_KIND]);
  });

  it("renders HVAC loads schedule with total tons, ft2/ton, site metadata, and non-convex alert", () => {
    const model = makeModelWithLoads();
    const block = renderHvacLoadsTable(model, { kind: "model" });
    expect(block.text).toContain("DESIGN STUDIO");
    expect(block.text).toContain("TOTAL / SUMMARY");
    expect(block.text).toContain("Richmond, VA");
    expect(block.text).toContain("Non-convex");
    expect(block.dependsOn).toContain("sp-104");
  });

  it("renders Psychrometric & Coil schedule comparing RTU DB vs DOAS Peak Enthalpy at site pressure", () => {
    const model = makeModelWithLoads();
    const block = renderPsychrometricCoilTable(model, { kind: "model" });
    expect(block.text).toContain("Summer 0.4% RTU DB");
    expect(block.text).toContain("Summer 0.4% DOAS Enthalpy");
    expect(block.text).toContain("Winter 99.6% Heating");
    expect(block.text).toContain("Richmond, VA");
  });

  it("does not award whole-unit capacity to either zone on the same assigned RTU", () => {
    const model = createShowcaseDemoModel("psychrometric-shared-unit");
    const zoneIds = ["zone-thermal-rtu1", "zone-vent-rtu1"].map(asElementId);
    for (const zoneId of zoneIds) {
      const scope = { kind: "zone", zoneId } as const;
      const coil = renderPsychrometricCoilTable(model, scope);
      expect(coil.unresolved).toEqual(["whole_unit_zone_scope"]);
      expect(coil.dependsOn).toEqual(expect.arrayContaining([...zoneIds, "rtu-1"]));
      expect(coil.text).toContain("RTU-1 serves 2 declared zones");
      expect(coil.text).toContain("RA — Indoor Return");
      expect(coil.text).not.toMatch(/Cooling Capacity Check|Coil Sensible Load|PASS:|FAIL:/);
      const loads = renderHvacLoadsTable(model, scope);
      expect(loads.text).toContain("Cooling Sens (Btu/h)");
      expect(loads.text).toContain("Cooling Lat (Btu/h)");
      expect(loads.dependsOn).toContain(zoneId === zoneIds[0] ? "lp-thermal-sp-102" : "lp-thermal-sp-201");
      expect(loads.dependsOn).not.toContain(zoneId === zoneIds[0] ? "lp-thermal-sp-201" : "lp-thermal-sp-102");
    }
    const modelCoil = renderPsychrometricCoilTable(model);
    expect(modelCoil.text).toContain("RTU-1 Cooling Capacity Check");
    expect(sceneToSvg(buildSheetSceneFor(model, asElementId("sheet-m301"), { projectName: "Synthetic Showcase" }))).toContain("Serving-unit links");
  });

  it("does not borrow another zone's serving equipment while an assignment is missing or dangling", () => {
    const model = createShowcaseDemoModel("psychrometric-missing-unit");
    const zoneId = asElementId("zone-thermal-rtu1");
    const zone = model.elements[zoneId];
    if (zone?.kind !== "zone") throw new Error("Missing Showcase zone fixture");
    const { servedBy, ...unassigned } = zone;
    expect(servedBy).toBe("rtu-1");
    for (const record of [unassigned, { ...unassigned, servedBy: asElementId("missing-rtu") }]) {
      const changed = { ...model, elements: { ...model.elements, [zoneId]: record } };
      const coil = renderPsychrometricCoilTable(changed, { kind: "zone", zoneId });
      expect(coil.unresolved).toEqual(["zone_serving_equipment"]);
      expect(coil.text).toContain("no resolved serving equipment");
      expect(coil.text).not.toMatch(/RTU-1|Cooling Capacity Check|Coil Sensible Load|PASS:|FAIL:/);
      expect(coil.dependsOn).not.toContain("rtu-1");
    }
  });

  it("keeps the existing calculation when this zone is the equipment's only documented assignment", () => {
    const model = createShowcaseDemoModel("psychrometric-dedicated-unit");
    const other = model.elements["zone-vent-rtu1"];
    if (other?.kind !== "zone") throw new Error("Missing Showcase zone fixture");
    const { servedBy, ...unassigned } = other;
    expect(servedBy).toBe("rtu-1");
    const changed = { ...model, elements: { ...model.elements, [other.id]: unassigned } };
    const coil = renderPsychrometricCoilTable(changed, { kind: "zone", zoneId: asElementId("zone-thermal-rtu1") });
    expect(coil.unresolved).not.toContain("whole_unit_zone_scope");
    expect(coil.text).toContain("RTU-1 Cooling Capacity Check");
  });
});
