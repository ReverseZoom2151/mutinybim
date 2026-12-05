import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, equipment, parts, runScript, sliceModel, units, type RoofInterfaceSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const rectangle = (x: number, y: number, w: number, d: number) => [at(x, y), at(x + w, y), at(x + w, y + d), at(x, y + d)];
const source = { underlayId: "pv-sheet", digest: "sha256:" + "1".repeat(64), locator: "Page 1, array A1" };

async function fixture() {
  let head: ModelState = { modelId: "roof-interface-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L2", name: "Roof", elevation: units.m(3) });
      building.roof(ctx, { level, id: "roof", form: "shed", slopeRise: 0.1,
        points: [at(0, 0), at(10, 0), at(10, 4), at(4, 4), at(4, 8), at(0, 8)] });
      const part = parts.part("Example equipment", { type: "RTU", category: "mechanical_equipment" });
      part.box({ length: units.m(2), width: units.m(1), height: units.m(0.5) });
      ctx.edit({ type: "save_part_types", label: "Example equipment", types: [{ typeId: "example.roof-part", definition: part.build() }] });
      equipment.place(ctx, { id: "rtu", level, type: "example.roof-part", at: at(2, 4), rotationDeg: 90 });
      ctx.edit({ type: "place_underlay", underlayId: source.underlayId, levelId: level,
        source: { format: "pdf", provider: "example.synthetic", ref: "pv", name: "Synthetic PV supplier plan", page: 1, sourceDigest: source.digest } });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "roof-setup" });
  if (out.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: RoofInterfaceSpec) {
  const script = defineScript({
    kind: "layout", reads: { ids: ["roof", "rtu", "pv-sheet"], partTypes: ["example.roof-part"], levels: true }, parameters: {},
    run(ctx) { ctx.report("Roof interface", building.roofInterface(ctx, spec)); },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "roof-interface" });
}

describe("building.roofInterface", () => {
  it("clips to the real L-shaped roof and distinguishes reservation union, array footprint, module area and load inputs", async () => {
    const head = await fixture(), before = JSON.stringify(head);
    const result = await review(head, { expected: { modelId: head.modelId, revision: head.revision }, roofId: "roof", reserve: [
      { id: "access", purpose: "access", min: at(0, 0), max: at(3, 5) },
      { id: "service", purpose: "clearance", min: at(2, 3), max: at(6, 6) },
    ], installations: [
      { id: "A", identity: { kind: "array", outline: rectangle(3, 3, 3, 2), moduleArea: units.of("area", 4, "m2"), source },
        loads: { source, installedMass: units.of("mass", 200, "kg"), specifiedWeight: units.of("force", 2, "kN"), loadCase: "Installed assembly" } },
      { id: "RTU", identity: { kind: "equipment", partId: "rtu" } },
    ] });
    if (result.kind !== "edits") throw new Error("Expected a report.");
    expect(result.steps).toBe(0);
    expect(result.report?.[0]?.value).toMatchObject({
      schema: "roof-structural-interface/1", purpose: "plan_coordination_only",
      snapshot: { modelId: head.modelId, revision: head.revision },
      roof: { levelId: "L2", planArea: { value: 56 }, reservedPlanArea: { value: 21 }, usablePlanArea: { value: 35, unit: "m2" } },
      reserve: [{ id: "access", onRoofPlanArea: { value: 15 } }, { id: "service", onRoofPlanArea: { value: 8 } }],
      installations: [
        { id: "A", footprintPlanArea: { value: 6 }, moduleArea: { value: 4 }, outsideRoofPlanArea: { value: 2 },
          reservedOverlaps: ["service"], loadInput: { installedMass: { value: 200, unit: "kg" },
            specifiedWeight: { value: 2000, unit: "N" }, source: { status: "pinned" } } },
        { id: "RTU", footprintPlanArea: { value: expect.closeTo(2, 8) }, moduleArea: null,
          reservedOverlaps: ["access", "service"], outline: [expect.objectContaining({ x: { kind: "length", unit: "mm", value: expect.closeTo(2500, 7) } }), expect.any(Object), expect.any(Object), expect.any(Object)] },
      ],
    });
    expect(JSON.stringify(head)).toEqual(before);
  });

  it("cannot turn absent reservations, stale array data and nonmatching force into a usable-area or load claim", async () => {
    const head = await fixture();
    const stale = { ...source, digest: "sha256:" + "9".repeat(64) };
    const result = await review(head, { roofId: "roof", installations: [
      { id: "A", identity: { kind: "array", outline: rectangle(1, 1, 2, 2), moduleArea: units.of("area", 4, "m2"), source: stale },
        loads: { source, specifiedWeight: units.of("mass", 200, "kg"), loadCase: "Installed assembly" } },
    ] });
    if (result.kind !== "edits") throw new Error("Expected a report.");
    expect(result.report?.[0]?.value).toMatchObject({ roof: { usablePlanArea: null },
      installations: [{ footprintPlanArea: null, moduleArea: null, source: { status: "stale" },
        loadInput: { specifiedWeight: null }, unresolved: expect.arrayContaining([expect.stringMatching(/structural load/)]) }] });
    await expect(review(head, { expected: { modelId: head.modelId, revision: 0 }, roofId: "roof" })).rejects.toThrow(/revision changed/);
  });
});
