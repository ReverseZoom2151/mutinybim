import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, electrical, equipment, runScript, sliceModel, units, type UtilityBoundarySpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const pin = (id: string, prefix: string) => ({ underlayId: id, digest: "sha256:" + prefix.repeat(64), locator: "Page 1, noted line" });
const scope = pin("scope-sheet", "1"), estimate = pin("estimate-sheet", "2"), charge = pin("charge-sheet", "3"), design = pin("design-sheet", "4");
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const xfmr = "builtin:transformer-75kva@1", panel = "builtin:panelboard-225@1";

async function fixture() {
  let head: ModelState = { modelId: "utility-boundary-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true, partTypes: [xfmr, panel] }, parameters: {},
    run(ctx) {
      const L1 = building.level(ctx, { id: "L1", name: "Service level", elevation: units.m(1) });
      equipment.place(ctx, { id: "service", level: L1, type: xfmr, at: at(2, 0), mark: "T-1" });
      equipment.place(ctx, { id: "receiving", level: L1, type: panel, at: at(5, 0), mark: "L-1" });
      ctx.edit({ type: "create_service_link", linkId: "feeder", sourceId: "service", members: [{ elementId: "receiving" }] });
      for (const p of [scope, estimate, charge, design]) ctx.edit({ type: "place_underlay", underlayId: p.underlayId, levelId: L1,
        source: { format: "pdf", provider: "example.synthetic", ref: p.underlayId, name: p.underlayId, page: 1, sourceDigest: p.digest } });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "utility-setup" });
  if (out.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: UtilityBoundarySpec) {
  const script = defineScript({
    kind: "layout", reads: { ids: ["service", "receiving", "feeder", "scope-sheet", "estimate-sheet", "charge-sheet", "design-sheet"], levels: true, partTypes: [xfmr, panel] }, parameters: {},
    run(ctx) { ctx.report("Utility evidence", electrical.utilityBoundary(ctx, spec)); },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "utility-review" });
}

const example: UtilityBoundarySpec = {
  boundary: { identifier: "T-1 service demarcation", endpoint: { partId: "service", connectorId: "primary" },
    utilitySide: "Review upstream transformer supply", customerSide: "Review receiving feeder", source: scope },
  receiving: { partId: "receiving", connectorId: "feeder" }, feederId: "feeder", feederSourcePort: "secondary",
  estimate: { amount: { minor: 250000, currency: "USD" }, reference: "Estimate 01", source: estimate },
  utilityIssuedCharge: { amount: { minor: 210000, currency: "EUR" }, issuingUtility: "Example utility", reference: "Charge notice", source: charge },
  design: { authorReference: "Electrical schedule A", capacity: units.of("power_apparent", 75, "kVA"), voltage: units.of("voltage", 208, "V"),
    frequency: units.of("frequency", 60, "Hz"), source: design },
  requiredInputs: [{ id: "scope", description: "Demarcation drawing", source: scope }, { id: "route", description: "Utility route" }],
};

describe("electrical.utilityBoundary", () => {
  it("binds saved native endpoints and keeps the project's estimate, external charge and reviewed design independent", async () => {
    const head = await fixture(), before = JSON.stringify(head);
    const result = await review(head, { ...example, expected: { modelId: head.modelId, revision: head.revision } });
    if (result.kind !== "edits") throw new Error("Expected a report.");
    expect(result.steps).toBe(0);
    const report = result.report?.[0]?.value;
    expect(report).toMatchObject({
      schema: "utility-boundary/1", purpose: "connection_evidence_only", snapshot: { modelId: head.modelId, revision: head.revision },
      boundary: { identifier: "T-1 service demarcation", endpoint: { state: "read", levelId: "L1",
        placement: { x: { value: 2000, unit: "mm" }, z: { value: 1000 } }, connectorVoltage: { value: 480, unit: "V" } }, source: { status: "pinned" } },
      receiving: { state: "read", connectorVoltage: { value: 208, unit: "V" } }, modeledFeeder: { state: "matches" },
      estimate: { amount: { minor: 250000, currency: "USD" }, reference: "Estimate 01" },
      utilityIssuedCharge: { amount: { minor: 210000, currency: "EUR" }, reference: "Charge notice", issuingUtility: "Example utility" },
      design: { capacity: { value: 75000, unit: "VA" }, voltage: { value: 208 }, frequency: { value: 60 } },
      requiredInputs: [{ status: "reference_present" }, { status: "unresolved", source: null }],
    });
    const adjusted = await review(head, { ...example, design: { ...example.design!, capacity: units.of("power_apparent", 50, "kVA") } });
    if (adjusted.kind !== "edits") throw new Error("Expected a report.");
    expect(adjusted.report?.[0]?.value).toMatchObject({ estimate: { amount: example.estimate!.amount },
      utilityIssuedCharge: { amount: example.utilityIssuedCharge!.amount }, design: { capacity: { value: 50000 } } });
    expect(JSON.stringify(head)).toEqual(before);
  });

  it("does not accept stale issuance, wrong units, unnamed model endpoints or a replaced revision", async () => {
    const head = await fixture();
    const result = await review(head, { ...example, receiving: { partId: "receiving", connectorId: "unreadable" },
      utilityIssuedCharge: { ...example.utilityIssuedCharge!, source: pin("charge-sheet", "9") },
      design: { ...example.design!, capacity: units.of("power_real", 75, "kW") } });
    if (result.kind !== "edits") throw new Error("Expected a report.");
    expect(result.report?.[0]?.value).toMatchObject({
      receiving: { state: "missing_connector" }, modeledFeeder: { state: "different_ends" },
      estimate: { amount: example.estimate!.amount }, utilityIssuedCharge: { amount: null, source: { status: "stale" } },
      design: { capacity: null }, unresolved: expect.arrayContaining([expect.stringMatching(/No current utility-issued charge/)]),
    });
    await expect(review(head, { ...example, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/revision changed/);
  });
});
