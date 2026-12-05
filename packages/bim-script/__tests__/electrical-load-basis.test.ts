import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, electrical, equipment, runScript, sliceModel, units, type ElectricalLoadBasisSpec, type ScriptOutput } from "@permitzip/bim-script";

const digest = "sha256:" + "1".repeat(64);
const changed = "sha256:" + "2".repeat(64);
const LOAD = { underlayId: "load-page", digest, locator: "Page 1, rows P1 and P2" };
const VA = (value: number) => units.of("power_apparent", value, "VA");
const W = (value: number) => units.of("power_real", value, "W");
const FEATURES = serverProtocol().features;
const READS = { ids: ["rec-1", "load-page"], partTypes: ["builtin:duplex-receptacle@1"], levels: true };

function apply(model: ModelState, output: ScriptOutput): ModelState {
  if (output.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  return withUpgradePolicy(() => true, () => {
    for (const batch of output.batches) {
      const applied = executeCommand(model, batch);
      if (!applied.ok) throw new Error(applied.error.message);
      model = { ...applied.model, revision: (model.revision + 1) as Revision };
    }
    return model;
  });
}

async function fixture(sourceDigest = digest): Promise<ModelState> {
  const head: ModelState = { modelId: "electrical-basis-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.mm(0) });
      equipment.place(ctx, { id: "rec-1", level, type: "builtin:duplex-receptacle@1", at: { x: units.mm(100), y: units.mm(150) }, mark: "R-01" });
      ctx.edit({ type: "place_underlay", underlayId: "load-page", levelId: level,
        source: { format: "pdf", provider: "example.synthetic", ref: "electrical", name: "Synthetic electrical schedule", page: 1, sourceDigest } });
    },
  });
  return apply(head, await runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "electrical-setup" }));
}

function review(head: ModelState, spec: ElectricalLoadBasisSpec, editFirst = false) {
  const script = defineScript({
    kind: "layout",
    reads: READS,
    parameters: {},
    run(ctx) {
      if (editFirst) building.level(ctx, { name: "Proposed extra level", elevation: units.mm(3000) });
      ctx.report("Load basis", electrical.loadBasis(ctx, spec));
    },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "electrical-review" });
}

describe("electrical.loadBasis", () => {
  it("adds only separately evidenced W and VA, while preserving excluded, missing and external utility facts", async () => {
    const head = await fixture();
    const serialized = JSON.stringify(head);
    const result = await review(head, {
      expected: { modelId: head.modelId, revision: head.revision },
      consumers: [
        { id: "R1", label: "Native receptacle", native: { partId: "rec-1", connectorId: "power" } },
        { id: "Pump", label: "Pump on schedule", declared: { source: LOAD, facts: {
          connectedW: units.of("power_real", 1.6, "kW"), connectedVa: units.of("power_apparent", 2, "kVA"),
          demandVa: VA(1750), frequency: units.of("frequency", 60, "Hz"), phase: "three_phase",
          coincidence: units.of("ratio", 75, "%"), inrush: units.of("current", 18, "A"),
        } } },
        { id: "Future", label: "Not included", exclusion: "Separate phase", declared: { source: LOAD, facts: { connectedVa: VA(9000) } } },
        { id: "Unknown", label: "Unresolved equipment" },
      ],
      utility: { availableVa: VA(8000), source: LOAD },
      projectDemand: { demandVa: VA(3300), source: LOAD },
      onsiteSources: [{ label: "Backup generator", source: LOAD }],
    });
    expect(result.kind).toBe("edits");
    if (result.kind !== "edits") throw new Error("Expected an edit-free handoff.");
    expect(result.steps).toBe(0);
    const report = result.report?.[0]?.value;
    expect(report).toMatchObject({
      schema: "electrical-load-basis/1", purpose: "basis_only", snapshot: { modelId: head.modelId, revision: head.revision },
      connectedSubtotals: { real: { value: 1600, unit: "W" }, apparent: { value: 2180, unit: "VA" }, realRows: 1, apparentRows: 2, includedRows: 3 },
      projectDemand: { value: { value: 3300, unit: "VA" } },
      utility: { reportedCapacity: { value: 8000, unit: "VA" } },
      onsiteSources: [{ label: "Backup generator" }],
      consumers: [
        { native: { state: "read", voltage: { value: 120, unit: "V" }, poles: 1 }, modeled: { connectedVa: { value: 180, unit: "VA" } },
          counted: { connectedVa: { value: 180, unit: "VA" } } },
        { declared: { demandVa: { value: 1750 }, frequency: { value: 60, unit: "Hz" }, phase: "three_phase",
          coincidence: { value: 0.75, unit: "1" }, inrush: { value: 18, unit: "A" } }, unresolved: [] },
        { excluded: "Separate phase", counted: {} }, { unresolved: expect.arrayContaining([expect.stringMatching(/No native or declared evidence/)]) },
      ],
    });
    expect(JSON.stringify(head)).toEqual(serialized);
  });

  it("drops stale and conflicting fields, refuses wrong-kind quantities, and leaves utility capacity unresolved", async () => {
    const head = await fixture(changed);
    const result = await review(head, { consumers: [
      { id: "Lost source", label: "Out-of-date sheet", declared: { source: LOAD, facts: { connectedVa: VA(2500) } } },
      { id: "Conflicting", label: "Native receptacle", native: { partId: "rec-1", connectorId: "power" },
        declared: { source: { ...LOAD, digest: changed }, facts: { connectedVa: VA(200), connectedW: VA(200) } } },
      { id: "DC", label: "DC load", declared: { source: { ...LOAD, digest: changed }, facts: { connectedW: W(45), phase: "dc" } } },
    ], utility: { source: LOAD, availableVa: VA(100000) } });
    if (result.kind !== "edits") throw new Error("Expected an edit-free handoff.");
    expect(result.report?.[0]?.value).toMatchObject({
      connectedSubtotals: { real: { value: 45 }, apparent: null, apparentRows: 0 },
      utility: { source: { status: "stale" } },
      consumers: [
        { source: { status: "stale" } },
        { unresolved: expect.arrayContaining(["The declared connectedW is not valid for that field.", "Declared and modeled connectedVa disagree."]) },
        { unresolved: [expect.not.stringContaining("frequency")] },
      ],
    });
  });

  it("refuses a stale snapshot, an edited working model and duplicate connector membership", async () => {
    const head = await fixture();
    const consumer = { id: "R1", label: "Receptacle", native: { partId: "rec-1", connectorId: "power" } };
    const spec = { consumers: [consumer] };
    await expect(review(head, { ...spec, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/model or revision changed/);
    await expect(review(head, spec, true)).rejects.toThrow(/without proposing edits/);
    await expect(review(head, { consumers: [consumer, { ...consumer, id: "R2" }] })).rejects.toThrow(/same part connector is named twice/);
  });
});
