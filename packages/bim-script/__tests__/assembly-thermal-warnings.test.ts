/**
 * @jest-environment node
 *
 * `building.assemblyThermal` warns, by layer, when a layer's material has no
 * thermal conductivity, instead of printing an R-value that quietly leaves the
 * layer out (idea #28, "Thermal properties on every built-in material, or a
 * loud refusal"). Built-in oak and clear glazing have no conductivity today.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { building, units } from "../src";

describe("building.assemblyThermal warns about layers it can't rate", () => {
  beforeAll(() => installFirstPartyAddOns());

  it("warns for a wood-and-glazing assembly, naming each layer it left out", () => {
    const env = building.assemblyThermal([
      { materialId: "architecture.wood_oak", thickness: units.mm(20) },
      { materialId: "architecture.batt_insulation", thickness: units.mm(90) },
      { materialId: "architecture.clear_glazing", thickness: units.mm(6) },
    ]);
    expect(env.missingThermalMaterials).toEqual(["architecture.wood_oak", "architecture.clear_glazing"]);
    expect(env.warnings).toHaveLength(2);
    expect(env.warnings[0]).toMatch(/^Layer 1 \(Oak Wood, architecture\.wood_oak\) has no thermal conductivity/);
    expect(env.warnings[1]).toMatch(/^Layer 3 \(Clear Glazing, architecture\.clear_glazing\) has no thermal conductivity/);
    expect(env.warnings[0]).toMatch(/R-value and U-value leave this layer out/);
    expect(env.warnings[0]).toMatch(/building\.materials\(\)/);
  });

  it("says a material id it doesn't know is not registered", () => {
    const env = building.assemblyThermal([
      { materialId: "architecture.batt_insulation", thickness: units.mm(90) },
      { materialId: "architecture.no_such_board", thickness: units.mm(12) },
    ]);
    expect(env.warnings).toEqual([expect.stringMatching(/^Layer 2 \(architecture\.no_such_board\) is not a registered material/)]);
  });

  it("has no warnings when every layer has a conductivity", () => {
    const env = building.assemblyThermal([
      { materialId: "architecture.brick_red", thickness: units.in(4) },
      { materialId: "architecture.batt_insulation", thickness: units.in(5.5) },
      { materialId: "architecture.gypsum_partition", thickness: units.in(0.625) },
    ]);
    expect(env.missingThermalMaterials).toEqual([]);
    expect(env.warnings).toEqual([]);
    expect(env.rImperial).toBeGreaterThan(0);
  });
});

it("refuses partial results in strict mode and names each missing layer", () => {
  const unknown = { materialId: "example.unknown", thickness: units.mm(10) };
  expect(building.assemblyThermal([unknown]).complete).toBe(false);
  expect(() => building.assemblyThermal([unknown, unknown], { requireComplete: true })).toThrow(/Layer 1 .*Layer 2 /);
  expect(() => building.assemblyThermal([], { requireComplete: true })).toThrow(/at least one layer/);
  const known = { materialId: "architecture.brick_red", thickness: units.mm(90) };
  expect(building.assemblyThermal([known], { requireComplete: true, includeAirFilms: false }).complete).toBe(true);
  expect(building.assemblyThermal([{ ...known, thickness: units.mm(0) }]).complete).toBe(false);
});
