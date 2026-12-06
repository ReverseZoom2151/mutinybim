/** @jest-environment node */
import { applyChangeset, DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Changeset, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, checkScriptOutput, checks, defineScript, documents, runScript, sliceModel, units, type DoorRatingSourcesSpec } from "../src";

installFirstPartyAddOns();
const FEATURES = serverProtocol().features;

const MODEL: ModelState = { modelId: "synthetic-doors", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const PIN = { assetRef: "synthetic-reference-1", digest: "sha256:" + "a".repeat(64), reading: "direct" as const,
  locator: { kind: "pdf_page" as const, page: 2 } };
const SPEC = {
  modelId: MODEL.modelId, revision: MODEL.revision, scheduleViewId: "door-list", codeReferenceId: "rule:spec",
  adoptedDeterminationId: "adopted-code", doorIds: ["door-a"],
};

type Options = { readonly edition?: string; readonly ocr?: boolean; readonly draft?: boolean; readonly competing?: boolean };

async function saved(options: Options = {}): Promise<ModelState> {
  const script = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "level-1", name: "Synthetic lower level", elevation: units.ft(0) });
      const wall = building.walls(ctx, { level, points: [{ x: units.ft(0), y: units.ft(0) }, { x: units.ft(28), y: units.ft(0) }],
        thickness: units.in(8), height: units.ft(10) }).element(1);
      const old = building.door(ctx, { id: "door-a", wall, along: units.ft(6), width: units.in(36), mark: "SY-A", fireRating: "90 min" });
      building.door(ctx, { id: "door-b", wall, along: units.ft(20), width: units.in(36), mark: "SY-B", fireRating: "20 min" });
      ctx.edit({ type: "create_element_type", typeId: "wall-type-proof", name: "Synthetic wall type", forKinds: ["wall"], values: { "arch.fire_resistance": 2 } });
      ctx.edit({ type: "set_element_type", elementIds: [wall], typeId: "wall-type-proof" });
      ctx.edit({ type: "set_element_values", elementIds: [wall], values: { "arch.fire_resistance": 3 } });
      documents.schedule(ctx, { id: "door-list", name: "Door list", classes: ["arch.door"], columns: ["mark", "fire_rating"] });
      documents.schedule(ctx, { id: "unrelated-list", name: "No doors", classes: ["arch.wall"], columns: ["mark", "fire_rating"] });
      documents.schedule(ctx, { id: "misleading-list", name: "Similar heading", classes: ["arch.door"],
        columns: ["mark", { id: "copy", kind: "field", path: "mark", heading: "Fire rating" }] });
      const adopt = { subject: { kind: "model" as const }, key: "code_of_record.building", value: "Synthetic Instrument",
        edition: options.edition ?? "R1", decidedBy: "Synthetic reviewer", decidedAt: "2026-12-06T00:00:00.000Z",
        reasoning: "Fixture source is adopted only for this synthetic read.", status: options.draft ? "draft" as const : "recorded" as const };
      ctx.decisions.record({ determinationId: "adopted-code", ...adopt });
      if (options.competing) ctx.decisions.record({ determinationId: "competing-adoption", ...adopt, edition: "R3" });
      documents.addCodeReference(ctx, {
        ruleId: "spec", title: "Synthetic door spec", summary: "Original test fixture notes.", discipline: "architecture",
        citation: { instrument: "Synthetic Instrument", edition: "R1", section: "S-DOOR" },
        verifiedBy: "Synthetic reviewer", verifiedAt: "2026-12-06T00:00:00.000Z", elementIds: [old],
        evidence: [{ ...PIN, reading: options.ocr ? "ocr_pending" : "direct" }],
      });
    },
  });
  const result = await runScript(script, { slice: sliceModel(MODEL, script.manifest.reads, [], FEATURES), scriptHash: "synthetic-door-sources", values: {} });
  const checked = checkScriptOutput(MODEL, result, { features: FEATURES, pictures: false });
  if (!checked.ok || result.kind !== "edits") throw new Error(JSON.stringify(checked));
  let after = MODEL;
  const history: Changeset[] = [];
  const featureSet = new Set(FEATURES);
  for (const [index, command] of result.batches.entries()) {
    const saved = withUpgradePolicy((feature) => featureSet.has(feature), () => planCommit(after, [], {
      actor: { id: "synthetic-reviewer", name: "Synthetic proof author", kind: "human" },
      baseRevision: after.revision, idempotencyKey: "create-proof-" + index, command,
    }, () => "2026-12-06T00:00:00.000Z", history));
    if (!saved.ok) throw new Error(saved.error.message);
    history.push(saved.changeset);
    after = applyChangeset(after, saved.changeset);
  }
  return JSON.parse(JSON.stringify(after)) as ModelState;
}

function read(model: ModelState, overrides: Partial<DoorRatingSourcesSpec> = {}, options: { readonly incomplete?: boolean; readonly workingEdit?: boolean } = {}) {
  const allKinds = [...new Set(Object.values(model.elements).map((el) => el.kind))];
  const script = defineScript({
    kind: "layout", reads: { levels: true, kinds: options.incomplete ? ["opening"] : allKinds }, parameters: {},
    run(ctx) {
      if (options.workingEdit) ctx.edit({ type: "set_element_values", elementIds: ["door-a"], values: { "arch.fire_rating": "20 min" } });
      ctx.report("Reviewed door sources", checks.reviewDoorRatingSources(ctx, { ...SPEC, revision: model.revision, ...overrides }));
    },
  });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), scriptHash: "door-source-read", values: {} });
}

it("keeps the native schedule, effective door, wall type, and cited adopted edition distinct", async () => {
  const model = await saved();
  const result = await read(model);
  expect(result.kind).toBe("edits");
  if (result.kind !== "edits") throw new Error("Missing script evidence.");
  expect(result.batches).toEqual([]);
  expect(result.report?.[0]?.value).toMatchObject({
    status: "sources_ready_for_human_review", modelId: model.modelId, revision: model.revision,
    reviewPriority: "life_safety_source_review",
    recordedAdoption: { id: "adopted-code", instrument: "Synthetic Instrument", edition: "R1" },
    specification: { id: "rule:spec", citation: { edition: "R1", section: "S-DOOR" }, directDocumentPins: [PIN], documentBytesVerified: false },
    items: [{ id: "door-a", missing: [], door: { mark: "SY-A", ratingHours: 1.5 },
      schedule: { rowKey: expect.any(String), label: "1.5-hour" }, host: { typeId: "wall-type-proof", typeRatingHours: 2, ratingHours: 3, hasInstanceOverride: true } }],
  });
});

it.each([
  [{ edition: "R2" }, "different_adopted_edition"],
  [{ ocr: true }, "specification_document_unchecked"],
  [{ draft: true }, "adopted_edition_unread_or_ambiguous"],
  [{ competing: true }, "adopted_edition_unread_or_ambiguous"],
] as const)("leaves different, OCR, draft or competing basis not checked (%j)", async (opts, expected) => {
  const result = await read(await saved(opts));
  expect(result.report?.[0]?.value).toMatchObject({
    status: "not_checked", reviewPriority: "life_safety_source_review",
    items: [{ status: "not_checked", missing: [expected] }],
  });
});

it("never retargets a schedule alias, heading, different view, or unrelated door citation", async () => {
  const model = await saved();
  for (const result of await Promise.all([
    read(model, { modelId: "elsewhere" }), read(model, { revision: model.revision - 1 }), read(model, {}, { incomplete: true }),
    read(model, { scheduleViewId: "misleading-list" }), read(model, { scheduleViewId: "Door list" }),
  ])) expect(result.report?.[0]?.value).toMatchObject({ status: "unavailable" });
  expect((await read(model, { scheduleViewId: "unrelated-list" })).report?.[0]?.value).toMatchObject({
    status: "not_checked", items: [{ missing: ["door_not_in_schedule"] }],
  });
  expect((await read(model, { doorIds: ["door-b"] })).report?.[0]?.value).toMatchObject({
    status: "not_checked", items: [{ missing: ["reference_not_anchored_to_door"] }],
  });
});

it("keeps an unapplied native downgrade out of the report", async () => {
  const model = await saved();
  const before = await read(model);
  const staged = await read(model, {}, { workingEdit: true });
  expect(staged.kind).toBe("edits");
  if (staged.kind !== "edits") throw new Error("Wrong preview.");
  expect(staged.batches.length).toBeGreaterThan(0);
  expect(staged.report?.[0]?.value).toEqual(before.report?.[0]?.value);
});
