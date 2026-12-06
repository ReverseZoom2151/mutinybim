/** @jest-environment node */
import { ARCHITECTURE_ADDON } from "@permitzip/bim-first-party";
import { catalogEntryOf, fieldProviderRegistry, withBaseFields, type ModelState } from "@permitzip/bim-kernel";
import { openSchedule } from "@permitzip/bim-kernel/schedules";
import { PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { builtinLibraryBundle, loadBundle } from "@permitzip/bim-library";
import { bimFormulaEngine, bimUnitsCatalog } from "@permitzip/bim-library/bim-formula";
import { DOOR_SCHEDULE, HARDWARE_SET_KEY } from "../src";
import { apply, door, emptyModel, level, openingsSet, saveSet, setValues, wall } from "./helpers/model";

const ARCH_HARDWARE = "arch.hardware_set";
const LEGACY_ONLY = "legacy-only";
const HAS_BOTH = "has-both";
const set = openingsSet();
const architectureOnly = PackSet.create([ARCHITECTURE_ADDON]);

function fixture(): ModelState {
  return apply(set, emptyModel("synthetic-hardware-field-isolation"), [
    level, wall("wall-1", 0), wall("wall-2", 1),
    door(LEGACY_ONLY, "wall-1"), door(HAS_BOTH, "wall-2"),
    saveSet("SYNTH-01", { name: "Synthetic structured set" }),
    // Even an ambiguous legacy string identical to an actual record key remains plain text.
    setValues([LEGACY_ONLY, HAS_BOTH], { [ARCH_HARDWARE]: "SYNTH-01" }),
    setValues([HAS_BOTH], { [HARDWARE_SET_KEY]: "SYNTH-01" }),
  ]);
}

function registryFor(packs: PackSet) {
  return withPackSet(packs, () => {
    const loaded = loadBundle(builtinLibraryBundle(), { formula: bimFormulaEngine, units: bimUnitsCatalog, registry: fieldProviderRegistry() });
    if (!loaded.ok) throw new Error(loaded.problems.map((p) => p.message).join("\n"));
    return withBaseFields(loaded.registry);
  });
}

function columns(model: ModelState, packs: PackSet, ids: readonly string[]) {
  const definition = {
    ...DOOR_SCHEDULE.item.definition,
    columns: ids.map((key) => ({ id: key, kind: "field" as const, path: key })),
  };
  return withPackSet(packs, () => {
    const rows = openSchedule(model, definition, { viewId: "hardware-fields", revision: model.revision, registry: registryFor(packs) }).rows();
    return Object.fromEntries(rows.elementIds.map((id, i) => [id, ids.map((key) => rows.values.get(key)?.values[i] ?? null)]));
  });
}

it("does not mistake the Architecture text for a structured set just because it matches an existing record name", () => {
  const model = fixture();
  const missing = runPackLint(model, set).filter((f) => f.rule === "openings.hardware_set_missing");
  expect(missing.map((f) => f.elementIds)).toEqual([[LEGACY_ONLY]]);
  expect(columns(model, set, [ARCH_HARDWARE, HARDWARE_SET_KEY])).toEqual({
    [LEGACY_ONLY]: ["SYNTH-01", null],
    [HAS_BOTH]: ["SYNTH-01", "SYNTH-01"],
  });
});

it("rename after saved serialization changes the structured reference but preserves the independent legacy field and geometry", () => {
  const model = fixture();
  const renamed = JSON.parse(JSON.stringify(apply(set, model, [saveSet("SYNTH-02", { name: "Renamed structured set" }, "SYNTH-01")]))) as ModelState;
  expect(columns(renamed, set, [ARCH_HARDWARE, HARDWARE_SET_KEY])).toEqual({
    [LEGACY_ONLY]: ["SYNTH-01", null],
    [HAS_BOTH]: ["SYNTH-01", "SYNTH-02"],
  });
  const a = model.elements[HAS_BOTH], b = renamed.elements[HAS_BOTH];
  if (a?.kind !== "opening" || b?.kind !== "opening") throw new Error("Missing synthetic door.");
  expect([b.id, b.hostId, b.position, b.offset]).toEqual([a.id, a.hostId, a.position, a.offset]);
  withPackSet(set, () => {
    expect(catalogEntryOf(renamed.elements, "openings.hardware_set", "SYNTH-01")).toBeNull();
    expect(catalogEntryOf(renamed.elements, "openings.hardware_set", "SYNTH-02")?.name).toBe("Renamed structured set");
  });
});

it("an Architecture-only reader and edit do not turn off-pack storage into a new reference", () => {
  const model = JSON.parse(JSON.stringify(fixture())) as ModelState;
  const before = JSON.stringify(model);
  expect(registryFor(architectureOnly).field("arch.door", HARDWARE_SET_KEY)).toBeFalsy();
  expect(columns(model, architectureOnly, [ARCH_HARDWARE])).toEqual({ [LEGACY_ONLY]: ["SYNTH-01"], [HAS_BOTH]: ["SYNTH-01"] });
  expect(runPackLint(model, architectureOnly).some((f) => f.rule.startsWith("openings."))).toBe(false);
  expect(JSON.stringify(model)).toBe(before);
  const updated = apply(architectureOnly, model, [setValues([HAS_BOTH], { [ARCH_HARDWARE]: "Field note A" })]);
  expect(columns(updated, architectureOnly, [ARCH_HARDWARE])).toEqual({ [LEGACY_ONLY]: ["SYNTH-01"], [HAS_BOTH]: ["Field note A"] });
  expect(columns(updated, set, [ARCH_HARDWARE, HARDWARE_SET_KEY])).toEqual({
    [LEGACY_ONLY]: ["SYNTH-01", null],
    [HAS_BOTH]: ["Field note A", "SYNTH-01"],
  });
});
