import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checks, defineScript, runScript, sliceModel, units, type AssemblyFireEvidenceSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const pin = (id: string, value: string) => ({ underlayId: id, digest: "sha256:" + value.repeat(64), locator: "Page 1, W1" });
const basis = pin("basis-page", "1"), evidence = pin("test-page", "2");
const resistance = (minutes: number, criteria = "Example resistance test") => ({
  kind: "resistance" as const, duration: units.of("time", minutes, "min"), criteria,
});
const reaction = { kind: "reaction_to_fire" as const, classification: "Class B", system: "Example classification" };
const pinResistance = { source: evidence, assemblyReference: "W-123", coverage: "assembly", performanceKind: "resistance" } as const;
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });

async function fixture() {
  let head: ModelState = { modelId: "fire-matrix-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.m(0) });
      ctx.edit({ type: "create_element_type", typeId: "f-type", name: "Example fire wall", forKinds: ["wall"], values: { "arch.fire_resistance": 1.5 } });
      ctx.edit({ type: "create_element", kind: "wall", elementId: "wall-1", levelId: L1, typeId: "f-type",
        placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 5000, y: 0 } }, size: { heightMm: 3000 } });
      building.window(ctx, { wall: "wall-1", id: "glazing", along: units.m(1.5), width: units.m(1), height: units.m(1) });
      building.roof(ctx, { level: L1, id: "roof-1", points: [at(0, 0), at(5, 0), at(5, 5), at(0, 5)] });
      for (const p of [basis, evidence]) ctx.edit({ type: "place_underlay", underlayId: p.underlayId, levelId: L1,
        source: { format: "pdf", provider: "example.synthetic", ref: p.underlayId, name: p.underlayId, page: 1, sourceDigest: p.digest } });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "fire-setup" });
  if (out.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: AssemblyFireEvidenceSpec) {
  const script = defineScript({
    kind: "layout", reads: { ids: ["wall-1", "f-type", "roof-1", "glazing", "basis-page", "test-page"], levels: true }, parameters: {},
    run(ctx) { ctx.report("Fire matrix", checks.assemblyFireEvidence(ctx, spec)); },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "fire-matrix" });
}

describe("checks.assemblyFireEvidence", () => {
  it("keeps requirement, declared performance, native type rating and matching references separate", async () => {
    const head = await fixture(), before = JSON.stringify(head);
    const result = await review(head, { expected: { modelId: head.modelId, revision: head.revision }, rows: [
      { id: "W-1", role: "wall", participants: ["wall-1"], requirement: { performance: resistance(60), basis },
        declaration: { performance: resistance(60), assemblyReference: "W-123" }, evidence: [pinResistance] },
      { id: "RF-1", role: "roof", participants: ["roof-1"], requirement: { performance: reaction, basis },
        declaration: { performance: reaction, assemblyReference: "RF-P1" },
        evidence: [{ ...pinResistance, assemblyReference: "RF-P1", performanceKind: "reaction_to_fire" }] },
    ] });
    if (result.kind !== "edits") throw new Error("Expected a report.");
    expect(result.steps).toBe(0);
    expect(result.report?.[0]?.value).toMatchObject({
      schema: "assembly-fire-evidence/1", purpose: "evidence_review_only", snapshot: { modelId: head.modelId, revision: head.revision },
      rows: [
        { id: "W-1", state: "ready_for_review", participants: [{ id: "wall-1", modeledResistance: { duration: { value: 90, unit: "min" }, source: "type", typeId: "f-type" } }],
          requirement: { basis: { status: "pinned" }, performance: { duration: { value: 60 } } },
          declaration: { performance: { duration: { value: 60 } }, assemblyReference: "W-123" }, evidence: [{ source: { status: "pinned" } }] },
        { id: "RF-1", state: "ready_for_review", declaration: { performance: reaction } },
      ],
    });
    expect(JSON.stringify(head)).toEqual(before);
  });

  it("does not promote product, stale, wrong-category or shorter-period data to assembly evidence", async () => {
    const head = await fixture();
    const result = await review(head, { rows: [
      { id: "P1", role: "penetration", participants: ["wall-1", "glazing"], requirement: { performance: resistance(90), basis },
        declaration: { performance: resistance(60), assemblyReference: "W-123" },
        evidence: [{ ...pinResistance, coverage: "product_only" }] },
      { id: "G", role: "glazing", participants: ["glazing"], requirement: { performance: resistance(60), basis },
        declaration: { performance: reaction, assemblyReference: "G1" },
        evidence: [{ ...pinResistance, performanceKind: "reaction_to_fire", assemblyReference: "G1", source: pin("test-page", "9") }] },
      { id: "S", role: "structural_protection", participants: ["missing-beam"] },
      { id: "J", role: "assembly_join", participants: ["wall-1"] },
    ] });
    if (result.kind !== "edits") throw new Error("Expected a report.");
    expect(result.report?.[0]?.value).toMatchObject({ rows: [
      { state: "unverified", unresolved: [expect.stringMatching(/shorter/), expect.stringMatching(/Product-only/)] },
      { state: "unverified", evidence: [{ source: { status: "stale" } }], unresolved: [expect.stringMatching(/different measures/), expect.stringMatching(/whole assembly/)] },
      { state: "unverified", participants: [{ kind: null }] },
      { state: "unverified", unresolved: expect.arrayContaining([expect.stringMatching(/every model member/)]) },
    ] });
    await expect(review(head, { expected: { modelId: head.modelId, revision: 0 }, rows: [{ id: "W", role: "wall", participants: ["wall-1"] }] })).rejects.toThrow(/revision changed/);
  });
});
