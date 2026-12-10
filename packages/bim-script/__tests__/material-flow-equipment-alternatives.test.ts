import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, equipment, parts, runScript, sliceModel, units, type MaterialFlowAlternativesReview, type MaterialFlowAlternativesSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const rectangle = (x: number, y: number, w: number, d: number) =>
  [{ x, y }, { x: x + w, y }, { x: x + w, y: y + d }, { x, y: y + d }].map((p) => ({ x: p.x * 1000, y: p.y * 1000 }));

function apply(head: ModelState, cmd: Command): ModelState {
  const result = withUpgradePolicy(() => true, () => executeCommand(head, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: (head.revision + 1) as Revision };
}

/** Two handling rooms on one open floor, with two alternative machines saved in different places. */
async function fixture() {
  let head: ModelState = { modelId: "equipment-alternatives", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "L1", name: "Production floor", elevation: units.m(0) });
      ctx.edit({ type: "create_space", spaces: [
        { spaceId: "receive-room", number: "1", name: "Receiving", levelId: level, outline: rectangle(0, 0, 3, 4), origin: { kind: "drawn" as const } },
        { spaceId: "process-room", number: "2", name: "Processing", levelId: level, outline: rectangle(6, 0, 3, 4), origin: { kind: "drawn" as const } },
        { spaceId: "floor-room", number: "3", name: "Open floor", levelId: level, outline: rectangle(0, 0, 12, 4), origin: { kind: "drawn" as const } },
      ] });
      const b = parts.part("Synthetic machine", { category: "mechanical_equipment", type: "Machine" });
      b.box({ length: units.m(2), width: units.m(1), height: units.m(1) });
      ctx.edit({ type: "save_part_types", label: "Synthetic machine", types: [{ typeId: "test.machine", definition: b.build() }] });
      equipment.place(ctx, { id: "machine-a", type: "test.machine", level, at: at(7.5, 2), rotationDeg: 90 });
      equipment.place(ctx, { id: "machine-b", type: "test.machine", level, at: at(4.5, 2), rotationDeg: 90 });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), scriptHash: "create-equipment-alternatives", values: {} });
  if (out.kind !== "edits") throw new Error("Expected layout fixture.");
  for (const batch of out.batches) head = apply(head, batch);
  return head;
}

const spec: MaterialFlowAlternativesSpec = {
  zones: [{ id: "receive", role: "receiving", spaceId: "receive-room", label: "Receiving" },
    { id: "process", role: "processing", spaceId: "process-room", label: "Processing" },
    { id: "floor", role: "storage", spaceId: "floor-room", label: "Open floor outline" }],
  direction: { from: "receive", to: "process" },
  corridorZoneId: "floor",
  assumption: "The open floor outline bounds both centerlines. No machine sweep is checked.",
  minimumEdgeMargin: units.mm(500),
  alternatives: [
    { id: "machine-in-process", path: [at(1, 2), at(7, 2)], equipment: [{ partId: "machine-a", zoneId: "process" }] },
    { id: "machine-on-floor", path: [at(1, 1.5), at(7, 1.5)], equipment: [{ partId: "machine-b", zoneId: "process" }],
      omitted: [{ id: "wrapper", label: "Stretch wrapper", reason: "Not yet selected; no footprint is modeled." }] },
  ],
  cycleAssumptions: [{ id: "batch", statement: "Declared: one pallet every four minutes. Not checked by this review." }],
};

async function review(head: ModelState, input: MaterialFlowAlternativesSpec) {
  const script = defineScript({ kind: "layout", reads: { ids: ["receive-room", "process-room", "floor-room", "machine-a", "machine-b"], levels: true, partTypes: ["test.machine"] }, parameters: {},
    run(ctx) { ctx.report("Equipment alternatives", building.compareMaterialFlowAlternatives(ctx, input)); } });
  const result = await runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), scriptHash: "equipment-alternatives", values: {} });
  if (result.kind !== "edits" || result.steps !== 0 || !result.report?.length) throw new Error(`Expected a read-only report: ${JSON.stringify(result)}`);
  return result.report[0]!.value as unknown as MaterialFlowAlternativesReview;
}

it("compares each alternative's saved machines, keeps a deliberately omitted machine and declared cycle figures unevaluated", async () => {
  const saved = await fixture();
  const before = JSON.stringify(saved);
  const result = await review(saved, { ...spec, expected: { modelId: saved.modelId, revision: saved.revision } });
  expect(result.alternatives).toMatchObject([
    { id: "machine-in-process", state: "meets_edge_margin", omitted: [],
      equipment: [{ partId: "machine-a", zoneId: "process", location: "within_named_zone", levelId: "L1" }] },
    { id: "machine-on-floor", state: "meets_edge_margin",
      equipment: [{ partId: "machine-b", zoneId: "process", location: "not_within_named_zone" }],
      omitted: [{ id: "wrapper", label: "Stretch wrapper", state: "declared_not_modeled" }] },
  ]);
  expect(result.cycleAssumptions).toEqual([{ id: "batch", statement: spec.cycleAssumptions![0]!.statement, state: "declared_not_evaluated" }]);
  expect(result.notEvaluated).toEqual(["throughput", "swept_path", "safety"]);
  // No invented capacity, speed or clearance figure appears anywhere in the review.
  expect(JSON.stringify(result)).not.toMatch(/throughputPer|cycleTime|swept[A-Z]|capacity/);
  expect(JSON.stringify(saved)).toEqual(before);
});

it("refuses a machine listed as both placed and omitted, and a missing machine stays unresolved", async () => {
  const saved = await fixture();
  const [first, second] = spec.alternatives;
  await expect(review(saved, { ...spec, alternatives: [first, { ...second, omitted: [{ id: "machine-b", label: "Machine B", reason: "Left out" }] }] }))
    .rejects.toThrow(/cannot also be placed equipment/);
  await expect(review(saved, { ...spec, alternatives: [first, { ...second, omitted: [{ id: " machine-b ", label: "Machine B", reason: "Left out" }] }] }))
    .rejects.toThrow(/each with a distinct ID/);
  await expect(review(saved, { ...spec, cycleAssumptions: [{ id: "batch", statement: "" }] })).rejects.toThrow(/cycle assumptions/);
  const missing = await review(saved, { ...spec, alternatives: [first, { ...second, equipment: [{ partId: "machine-c", zoneId: "process" }] }] });
  expect(missing.alternatives[1]!.equipment).toMatchObject([{ partId: "machine-c", location: "unresolved", footprint: [] }]);
});
