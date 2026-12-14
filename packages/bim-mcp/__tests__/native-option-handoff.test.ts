/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { exportDxf, parseCadFile } from "@permitzip/bim-cad";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, asRevision, canonicalJson, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { measure } from "@permitzip/bim-units";
import { KIT_EXAMPLE_SOURCES, type SpaceRegionLayoutReport } from "@permitzip/bim-script";
import { AgentSession, agentActor, compareSavedDesignOptionBatches, InMemorySavedOptionBatchCatalogStore,
  InMemorySavedOptionSelectionStore, prepareSavedDesignOptionBatch, SavedDesignOptionCatalog, SavedDesignOptionSelections,
  type SavedDesignOptionsSpec } from "@permitzip/bim-sync";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer } from "@permitzip/bim-mcp/local";

const modelId = "synthetic-options", held = "sp-102", moving = "sp-105";
const rect = (x: number, y: number) => [{ x, y }, { x: x + 2000, y }, { x: x + 2000, y: y + 2000 }, { x, y: y + 2000 }];
function change(model: ModelState, cmd: Command) {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, cmd));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
}

function fixture() {
  let model: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const [levelId, elevationMm] of [["L1", 0], ["L2", 4000]] as const) {
    model = change(model, { type: "create_level", levelId, name: levelId, elevationMm });
    model = change(model, { type: "create_view", viewId: "plan-" + levelId, name: "Plan " + levelId, viewType: "floor_plan", props: { level: levelId, scale: 48 } });
  }
  model = change(model, { type: "create_element", kind: "slab", elementId: "shell", levelId: "L1", size: { thicknessMm: 200 },
    placement: { kind: "area", outline: [{ x: 0, y: 0 }, { x: 10000, y: 0 }, { x: 10000, y: 8000 }, { x: 0, y: 8000 }] } });
  return change(model, { type: "create_space", spaces: [
    { levelId: "L1", spaceId: held, name: "Kept", number: "01", outline: rect(0, 0) },
    { levelId: "L1", spaceId: moving, name: "Plotter", number: "02", outline: rect(3000, 1000) },
    { levelId: "L2", spaceId: "excluded", name: "EXCLUDED", number: "99", outline: rect(500, 300) },
  ] });
}

type Body = Record<string, unknown>;
type Layout = Extract<SpaceRegionLayoutReport, { inputDigest: string }>;
const source = KIT_EXAMPLE_SOURCES["native-space-region-options"]!
  .replace("point(14200, 6200), max: point(17200, 8800)", "point(0, 0), max: point(10000, 8000)");
// This handoff requests exactly one model write, so omit the example's separate public determination.
const exportSource = source.split("\n").filter((line) => !line.includes("ctx.note(")).join("\n").replace('    ctx.report("Native placements"', [
  '    if (placement.state === "staged") ctx.export({ target: "dxf", scope: { kind: "view", viewId: "plan-L1" }, label: "Selected option", fileName: "selected.dxf" });',
  '    ctx.report("Native placements"',
].join("\n"));
const reader = (s: AgentSession) => ({ confirmedModel: () => s.model(), request: s.request.bind(s) });
async function save(s: AgentSession, name: string) {
  const answer = await s.request({ type: "version_save", name });
  if (answer.type !== "version_saved") throw new Error(JSON.stringify(answer));
  const { versionId, revision } = answer.version;
  return { versionId, revision };
}

const inspect = (data: Uint8Array) => parseCadFile(data, { format: "dxf" }).vectors;
const draw = (model: ModelState) => exportDxf(model, { kind: "view", viewId: asElementId("plan-L1") }).bytes;
const checksum = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

// Separate evidence from the native records and from the actual delivered drawing.
// The plan shows labels at their centers. It cannot prove the room outline by itself.
function evaluate(before: ModelState, after: ModelState, data: Uint8Array, sha256: string) {
  const keys = new Set([...Object.keys(before.elements), ...Object.keys(after.elements)]);
  const changed = [...keys].filter((id) => canonicalJson(before.elements[id] ?? null) !== canonicalJson(after.elements[id] ?? null));
  if (!changed.length) return "no_edit";
  if (changed.length !== 1 || changed[0] !== moving || before.modelId !== after.modelId ||
    after.revision !== before.revision + 1 || canonicalJson(before.connections) !== canonicalJson(after.connections) ||
    canonicalJson(before.settings) !== canonicalJson(after.settings)) return "wrong_scope";
  const room = after.elements[moving];
  if (room?.kind !== "space" || room.bounds.kind !== "outline" ||
    canonicalJson(room.bounds.outline) !== canonicalJson(rect(8000, 3000))) return "wrong_geometry";
  if (checksum(data) !== sha256) return "wrong_file";
  const actual = inspect(data);
  if (actual.texts?.some((t) => t.text === "EXCLUDED")) return "excluded_content";
  return canonicalJson(actual) === canonicalJson(inspect(draw(after))) ? "accepted" : "wrong_view";
}

test("two authorized native layout rounds retain the first and hand off only the selected guarded edit", async () => {
  installFirstPartyAddOns();
  const exportsDir = await mkdtemp(join(tmpdir(), "option-proof-"));
  const models = startInMemoryModelServer({ branches: true, seededModelsOnly: true });
  await models.seed(fixture());
  const host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "ask", exportsDir });
  const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
  const client = new Client({ name: "option-proof", version: "1" }, { capabilities: { elicitation: {} } });
  let approve = false, prompts = 0;
  client.setRequestHandler(ElicitRequestSchema, async () => {
    prompts++;
    return approve ? { action: "accept", content: { approve: true } } : { action: "decline" };
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const actor = agentActor("local-user", "layout", "Layout reviewer");
  const sessions: AgentSession[] = [];
  async function connect(id: string) {
    const s = await AgentSession.open({ url: models.url, token: "local", modelId: id, actor, socketFactory: models.socketFactory });
    sessions.push(s);
    return s;
  }
  async function call(name: string, args: Body) {
    const result = await client.callTool({ name, arguments: args });
    const text = (result.content as { text?: string }[])[0]?.text;
    if (!text) throw new Error("Missing tool result");
    return JSON.parse(text) as Body;
  }
  async function layout(id: string, scriptSource = source) {
    const result = await call("bim_run_script", { model_id: id, script: { source: scriptSource } });
    expect(result).toMatchObject({ status: "reported", report: [{ value: { state: "reviewed" } }] });
    return (result.report as [{ value: Layout }])[0].value;
  }
  try {
    await Promise.all([server.connect(b), client.connect(a)]);
    const base = await connect(modelId);
    const frozenBase = await save(base, "Frozen base");
    const readers = new Map<string, ReturnType<typeof reader>>();
    const catalog = new SavedDesignOptionCatalog<string>(new InMemorySavedOptionBatchCatalogStore(), async (who, exact) => {
      const authorized = exact === modelId ? reader(base) : readers.get(exact);
      return who === "owner" && authorized ? { actorId: actor.id, canPublish: true, reader: authorized } : null;
    });
    const brief: SavedDesignOptionsSpec["brief"] = {
      title: "Fixed service bay", sources: ["Synthetic program A"], envelopeId: "shell", levelIds: ["L1"],
      program: [held, moving].map((id) => ({ id, label: id, minimumArea: measure("area", 4, "m2"), priority: "required", retainOutline: id === held })),
    };
    async function round(name: string, ids: string[]) {
      const plan = await layout(modelId);
      expect(plan.baseRevision).toBe(frozenBase.revision);
      const options: SavedDesignOptionsSpec["options"][number][] = [];
      for (const id of ids) {
        const candidate = plan.options.find((item) => item.id === id)!;
        const title = name + " " + id;
        const answer = await base.request({ type: "branch_create", name: title, fromRevision: frozenBase.revision });
        if (answer.type !== "branch_saved") throw new Error(JSON.stringify(answer));
        const { branch } = answer;
        const editor = await connect(branch.modelId);
        // This fixture has a 2 m square room. Verify both extents against the authorized sample.
        const outline = rect(candidate.min.x.value * 1000, candidate.min.y.value * 1000);
        expect(outline[2]).toEqual({ x: candidate.max.x.value * 1000, y: candidate.max.y.value * 1000 });
        const applied = await editor.edit({ type: "redraw_spaces_in_region", modelId: branch.modelId, baseRevision: editor.revision(),
          levelId: "L1", region: { min: { x: 0, y: 0 }, max: { x: 10000, y: 8000 } }, keepSpaceIds: [...plan.keptIds],
          spaces: [{ spaceId: plan.moveSpaceId, outline }] }, { idempotencyKey: title });
        expect(applied).toMatchObject({ status: "saved" });
        const saved = await save(editor, title);
        const fresh = await connect(branch.modelId);
        expect(fresh.model().elements[moving]).toHaveProperty("bounds.outline", outline);
        readers.set(branch.modelId, reader(fresh));
        options.push({ title, branchId: branch.branchId, saved });
      }
      const spec = { baseModelId: modelId, frozenBase, brief, options };
      const recipe = { id: plan.policy, version: "1", constraintPolicy: plan.inputDigest };
      const batch = await prepareSavedDesignOptionBatch(reader(base), readers, spec, { round: name, recipe });
      if (batch.state !== "prepared") throw new Error(batch.reason);
      expect(await catalog.publish("owner", modelId, batch.serialized)).toMatchObject({ state: "published" });
      return { ...batch, spec, recipe, plan };
    }
    const first = await round("One", ["x2-y1", "x3-y1"]);
    const retained = await catalog.open("owner", modelId, first.receipt.digest);
    expect(retained.state).toBe("opened");
    const second = await round("Two", ["x2-y3", "x3-y3"]);
    expect(second.plan).toEqual(first.plan);
    expect(second.receipt.briefDigest).toBe(first.receipt.briefDigest);
    expect(second.receipt.recipe).toEqual(first.receipt.recipe);
    expect(second.receipt.frozenBase).toEqual(first.receipt.frozenBase);
    expect(second.receipt.digest).not.toBe(first.receipt.digest);
    expect(await catalog.open("owner", modelId, first.receipt.digest)).toEqual(retained);
    expect(compareSavedDesignOptionBatches(first.serialized, second.serialized)).toEqual({ state: "same_input_new_options", sharedOptions: 0 });
    const narrowed = await layout(modelId, source.replace("point(10000, 8000)", "point(9500, 8000)"));
    expect(narrowed.inputDigest).not.toBe(first.plan.inputDigest);
    // Changed engine and version are declared drift, not a claim that a different engine ran.
    for (const [recipe, reason] of [[{ ...second.recipe, id: "different-engine" }, "recipe"], [{ ...second.recipe, version: "2" }, "recipe"],
      [{ ...second.recipe, constraintPolicy: narrowed.inputDigest }, "constraint_policy"]] as const) {
      const drift = await prepareSavedDesignOptionBatch(reader(base), readers, second.spec, { round: "Changed", recipe });
      if (drift.state !== "prepared") throw new Error(drift.reason);
      expect(compareSavedDesignOptionBatches(first.serialized, drift.serialized)).toEqual({ state: "different_input", changed: [reason] });
    }
    const pins = first.receipt.options.map(({ branchId, saved }) => ({ branchId, revision: saved.revision, versionId: saved.versionId }));
    const selection = { batchId: first.receipt.digest, left: pins[0]!, right: pins[1]! };
    expect(await catalog.comparePair("guest", modelId, selection)).toEqual({ state: "not_available" });
    const otherId = modelId + "~" + selection.left.branchId;
    const otherBranch = readers.get(otherId)!;
    const otherBefore = otherBranch.confirmedModel();
    readers.delete(otherId);
    expect(await catalog.comparePair("owner", modelId, selection)).toEqual({ state: "not_available" });
    readers.set(otherId, otherBranch);
    expect(await catalog.comparePair("owner", modelId, selection)).toMatchObject({ state: "compared", evidence: { changedNativeIds: [moving] } });
    const choices = new SavedDesignOptionSelections(catalog, new InMemorySavedOptionSelectionStore());
    const selected = await choices.record("owner", modelId, { selection, winner: selection.right, rationale: "Keep the west bay clear.", unresolvedQuestions: [] });
    if (selected.state !== "recorded") throw new Error(JSON.stringify(selected));
    const exact = modelId + "~" + selected.record.winner.branchId;
    const before = (await models.head(exact))!;
    expect(before.revision).toBe(selected.record.winner.revision);
    const review = await layout(exact);
    const stage = (digest: string) => call("bim_run_script", { model_id: exact, script: { source: exportSource }, values: { option_id: "x3-y2", input_digest: digest } });
    expect(await call("bim_check_output", { script: { source: exportSource } })).toMatchObject({ status: "ok" });
    const stale = await stage(first.plan.inputDigest);
    expect(stale).toMatchObject({ status: "reported", report: [{ value: { state: "refused" } }] });
    expect(stale).not.toHaveProperty("apply_with");
    expect(await readdir(exportsDir)).toEqual([]);
    const preview = await stage(review.inputDigest);
    const request = { target: "dxf", scope: { kind: "view", viewId: "plan-L1" }, file_name: "selected.dxf" };
    expect(preview).toMatchObject({ status: "previewed", branch: { id: selected.record.winner.branchId },
      changes: { edits: 1, creates: 0, deletes: 0 },
      export_manifest: { status: "pending_approval", base_revision: before.revision, files: [request] } });
    const args = (preview.apply_with as { args: Body }).args;
    const misdirected = await call("bim_apply_output", { ...args, model_id: modelId, branch: selection.left.branchId });
    expect(misdirected).toMatchObject({ nothing_changed: true });
    expect(prompts).toBe(0);
    expect(await models.head(otherId)).toEqual(otherBefore);
    expect(await call("bim_apply_output", args)).toMatchObject({ status: "not_approved" });
    expect(await readdir(exportsDir)).toEqual([]);
    expect(await models.head(exact)).toEqual(before);
    approve = true;
    const saved = await call("bim_apply_output", args);
    expect(saved).toMatchObject({ status: "saved", revision: before.revision + 1, exported_files: [request] });
    expect(prompts).toBe(2);
    const after = (await connect(exact)).model();
    expect(after.elements[moving]).toHaveProperty("bounds.outline", rect(8000, 3000));
    expect(after.elements[held]).toEqual(before.elements[held]);
    expect(await catalog.open("owner", modelId, first.receipt.digest)).toEqual(retained);
    const [file] = saved.exported_files as [{ file_path: string; sha256: string; revision: number }];
    expect(file.revision).toBe(after.revision);
    const bytes = await readFile(file.file_path);
    expect(evaluate(before, after, bytes, file.sha256)).toBe("accepted");
    expect(inspect(bytes).texts?.map((t) => t.text)).toContain("PLOTTER");
    expect(evaluate(before, before, bytes, file.sha256)).toBe("no_edit");
    const wrong = change(before, { type: "edit_space", spaceId: held, outline: rect(0, 3000) });
    expect(evaluate(before, wrong, bytes, file.sha256)).toBe("wrong_scope");
    const equalView = change(before, { type: "edit_space", spaceId: moving, outline: [
      { x: 8100, y: 3100 }, { x: 9900, y: 3100 }, { x: 9900, y: 4900 }, { x: 8100, y: 4900 },
    ] });
    expect(inspect(draw(equalView))).toEqual(inspect(bytes));
    expect(evaluate(before, equalView, bytes, file.sha256)).toBe("wrong_geometry");
    const leaked = draw(change(after, { type: "edit_space", spaceId: "excluded", levelId: "L1" }));
    expect(evaluate(before, after, leaked, checksum(leaked))).toBe("excluded_content");
    const previous = draw(before);
    expect(evaluate(before, after, previous, checksum(previous))).toBe("wrong_view");
    expect(evaluate(before, after, previous, file.sha256)).toBe("wrong_file");
    expect(await models.head(otherId)).toEqual(otherBefore);
    expect(await models.head(modelId)).toEqual(base.model());
    expect((await models.head(modelId))?.revision).toBe(frozenBase.revision);
  } finally {
    for (const session of sessions) session.close();
    await client.close();
    host.dispose();
    await models.close();
    await rm(exportsDir, { recursive: true, force: true });
  }
}, 180_000);
