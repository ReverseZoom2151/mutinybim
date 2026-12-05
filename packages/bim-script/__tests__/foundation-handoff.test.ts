import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, runScript, sliceModel, units, type FoundationHandoffSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const datum = "Example vertical datum";
const pin = (id: string, char: string, locator: string) => ({ underlayId: id, digest: "sha256:" + char.repeat(64), locator });
const anchors = pin("anchor-sheet", "1", "Anchor plan, Line A");
const ground = pin("ground-sheet", "2", "Ground schedule, row G-1");
const reactions = pin("reaction-sheet", "3", "Reactions, SVC-1");

async function fixture(surveyed = true) {
  let head: ModelState = { modelId: "foundation-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const levelId = building.level(ctx, { id: "L1", name: "Set-out level", elevation: units.m(1) });
      building.footing(ctx, { id: "pad-a", level: levelId, at: { x: units.m(2), y: units.m(3) }, width: units.m(1), baseOffset: units.mm(-150), mark: "P-A" });
      building.footing(ctx, { id: "pad-b", level: levelId, at: { x: units.m(12), y: units.m(3) }, width: units.m(1), thickness: units.mm(400), mark: "P-B" });
      if (surveyed) {
        ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 100000, northSouth: 200000, elevation: 99000 } });
        building.setSiteCrs(ctx, { crsCode: "LOCAL:SYNTHETIC", verticalDatum: datum, linearUnit: "m" });
      }
      for (const source of [anchors, ground, reactions]) {
        ctx.edit({ type: "place_underlay", underlayId: source.underlayId, levelId,
          source: { format: "pdf", provider: "example.synthetic", ref: source.underlayId, name: source.underlayId, page: 1, sourceDigest: source.digest } });
      }
    },
  });
  const output = await runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "foundation-setup" });
  if (output.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of output.batches) {
    const applied = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!applied.ok) throw new Error(applied.error.message);
    head = { ...applied.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

const exampleA1 = { id: "A1", padId: "pad-a", levelId: "L1", at: { x: units.m(2), y: units.m(3) }, levelOffset: units.mm(0), source: anchors };

function handoff(head: ModelState, spec: FoundationHandoffSpec, editFirst = false) {
  const script = defineScript({
    kind: "layout",
    reads: { ids: ["pad-a", "pad-b", "anchor-sheet", "ground-sheet", "reaction-sheet", "site"], levels: true },
    parameters: {},
    run(ctx) {
      if (editFirst) building.level(ctx, { name: "Proposed extra level", elevation: units.m(4) });
      ctx.report("Foundation references", building.foundationHandoff(ctx, spec));
    },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "foundation-report" });
}

describe("building.foundationHandoff", () => {
  it("uses native pad placements, directed slope and supplied, signed schedule components without editing the model", async () => {
    const head = await fixture();
    const saved = JSON.stringify(head);
    const result = await handoff(head, {
      expected: { modelId: head.modelId, revision: head.revision },
      pads: ["pad-a", "pad-b"], anchors: [exampleA1,
        { ...exampleA1, id: "A2", padId: "pad-b", at: { x: units.m(12), y: units.m(3) }, levelOffset: units.mm(200) },
        { ...exampleA1, id: "A3", levelOffset: units.mm(10) }],
      lines: [
        { id: "AB", fromAnchor: "A1", toAnchor: "A2" }, { id: "BA", fromAnchor: "A2", toAnchor: "A1" },
        { id: "vertical", fromAnchor: "A1", toAnchor: "A3" }],
      ground: [{ padId: "pad-a", station: "G-1", verticalDatum: datum, elevation: units.m(99.6), source: ground }],
      reactions: [{ padId: "pad-a", anchorId: "A1", loadCase: "SVC-1", axes: "Supplier XYZ, Z up",
        source: reactions, values: { forceX: units.of("force", 0, "kN"), forceZ: units.of("force", -20, "kN"), momentY: units.of("moment", 3.2, "kN.m") } }],
    });
    if (result.kind !== "edits") throw new Error("Expected an edit-free handoff.");
    expect(result.steps).toBe(0);
    const report = result.report?.[0]?.value;
    expect(report).toMatchObject({
      schema: "foundation-anchor-handoff/1", purpose: "reference_only",
      snapshot: { modelId: head.modelId, revision: head.revision }, frame: { crsCode: "LOCAL:SYNTHETIC", verticalDatum: datum },
      pads: [
        { id: "pad-a", label: "P-A", level: { id: "L1", elevation: { value: 1000, unit: "mm" } },
          modelPosition: { x: { value: 2000 }, y: { value: 3000 }, z: { value: 850 } },
          sharedPosition: { x: { value: 102000 }, y: { value: 203000 }, z: { value: 99850 } }, unresolved: [] },
        { id: "pad-b", unresolved: expect.arrayContaining([expect.stringMatching(/ground evidence/), expect.stringMatching(/reactions/)]) },
      ],
      anchors: [
        { id: "A1", modelPosition: { z: { value: 1000 } }, source: { status: "pinned", page: 1, locator: anchors.locator } },
        { id: "A2", modelPosition: { z: { value: 1200 } } }, { id: "A3" }],
      lines: [
        { id: "AB", planLength: { value: 10000 }, rise: { value: 200 }, slope: { value: 2, unit: "%" } },
        { id: "BA", slope: { value: -2 } }, { id: "vertical", slope: null, unresolved: [expect.stringMatching(/zero/)] }],
      ground: [{ station: "G-1", elevation: { value: expect.closeTo(99600, 8) }, unresolved: [] }],
      reactions: [{ loadCase: "SVC-1", axes: "Supplier XYZ, Z up", values: { forceX: { value: 0, unit: "N" },
        forceZ: { value: -20000, unit: "N" }, momentY: { value: 3200, unit: "N.m" } }, unresolved: [] }],
    });
    expect(JSON.stringify(report)).not.toMatch(/"(width|depth|size|thickness|reactionTotal|bearingCapacity|approved)"/);
    expect(JSON.stringify(head)).toEqual(saved);
  });

  it("leaves stale, wrong-datum and wrong-kind schedule rows unresolved", async () => {
    const head = await fixture(false);
    const result = await handoff(head, {
      pads: ["pad-a", "missing-pad"],
      anchors: [{ ...exampleA1, source: { ...anchors, digest: ground.digest } }],
      lines: [{ id: "unread", fromAnchor: "A1", toAnchor: "A2" }],
      ground: [{ padId: "pad-a", station: "G-1", verticalDatum: "Other", elevation: units.m(100), source: ground }],
      reactions: [{ padId: "pad-a", anchorId: "A1", loadCase: "SVC-2", axes: "Source axes",
        source: { ...reactions, underlayId: "missing-file" }, values: { forceX: units.of("moment", 2, "N.m") } }],
    });
    if (result.kind !== "edits") throw new Error("Expected an edit-free handoff.");
    expect(result.report?.[0]?.value).toMatchObject({
      frame: { crsCode: null, verticalDatum: null },
      pads: [{ modelPosition: expect.any(Object), sharedPosition: null, unresolved: expect.arrayContaining([
        expect.stringMatching(/anchor/), expect.stringMatching(/ground/), expect.stringMatching(/reactions/),
      ]) }, { id: "missing-pad", modelPosition: null }],
      anchors: [{ source: { status: "stale" }, modelPosition: null }],
      lines: [{ slope: null }],
      ground: [{ source: { status: "pinned" }, unresolved: [expect.stringMatching(/datum/)] }],
      reactions: [{ source: { status: "missing" }, unresolved: expect.arrayContaining([expect.stringMatching(/unresolved/), expect.stringMatching(/wrong kind/)]) }],
    });
  });

  it("refuses duplicate IDs, changed revisions or a proposed edit", async () => {
    const head = await fixture();
    const spec = { pads: ["pad-a"] };
    await expect(handoff(head, { ...spec, anchors: [exampleA1, exampleA1] })).rejects.toThrow(/unique non-empty key/);
    await expect(handoff(head, { ...spec, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/model or revision changed/);
    await expect(handoff(head, spec, true)).rejects.toThrow(/without proposing edits/);
  });
});
