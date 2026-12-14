/** @jest-environment node */
import { assemblyThermalSummary, layerSetOf, PROJECT_ASSEMBLIES_FEATURE, readClassifiedElement } from "../src";
import { commit, emptyModel, tryCommit } from "./c5e-r3-fixtures";

const material = { id: "board", name: "Panel", source: "Synthetic fixture", thermalConductivityWPerMK: 0.1 };
const layer = { materialId: "board", thicknessMm: 100 };
const create = { type: "create_element_type", typeId: "test.panel", name: "Panel", forKinds: ["wall"], assembly: { materials: [material], layers: [layer, layer] } };
const start = emptyModel("test-assembly");

it("reads the type and its project conductivity after saving and reopening", () => {
  const m = commit(start, create);
  const el = JSON.parse(JSON.stringify(m.elements["test.panel"]));
  expect(readClassifiedElement(el)).toMatchObject({ ok: true });
  expect(readClassifiedElement({ ...el, size: { thicknessMm: 199 } }).ok).toBe(false);
  expect(readClassifiedElement({ ...el, assembly: { ...el.assembly, id: "another" } }).ok).toBe(false);
  expect(el.size.thicknessMm).toBe(200);
  const set = layerSetOf(m.elements, el);
  if (!set) throw new Error("Missing set");
  expect(assemblyThermalSummary(set)).toMatchObject({ rSiM2KPerW: 2.17, missingThermalMaterials: [] });
  expect(tryCommit(m, { type: "set_element_values", elementIds: [el.id], values: { "material.layer_set": null } })).toMatchObject({ ok: false });
});
it("refuses an older peer and a contradictory explicit size", () => {
  expect(tryCommit(start, create, f => f !== PROJECT_ASSEMBLIES_FEATURE)).toMatchObject({ ok: false, message: expect.stringContaining("Update") });
  expect(tryCommit(start, { ...create, size: { thicknessMm: 100 } }).ok).toBe(false);
});
it.each([
  { materials: [material, material] },
  { materials: [{ ...material, source: " " }] },
  { materials: [{ ...material, thermalConductivityWPerMK: 0 }] },
  { layers: [{ ...layer, thicknessMm: -10 }] },
  { layers: [{ ...layer, materialId: "unknown" }] },
  { layers: [{ ...layer, thicknessMm: 1.01 }] },
  { layers: Array(11).fill(layer) },
])("rejects incomplete or ambiguous build-ups %j", (change) => {
  expect(tryCommit(start, { ...create, assembly: { ...create.assembly, ...change } }).ok).toBe(false);
});
