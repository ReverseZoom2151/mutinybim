/** @jest-environment node */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession, agentActor, readSavedOptionSheet } from "@permitzip/bim-sync";
import { resolve } from "node:path";
import { asRevision, DEFAULT_SETTINGS, executeCommand, buildSheetSceneFor, sceneToSvg, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { KIT_EXAMPLE_SOURCES } from "@permitzip/bim-script";
import { createBimToolServer, LOCAL_SCHEMAS } from "../src";
import { createLocalHost, startInMemoryModelServer } from "../src/local";

const repoRoot = resolve(__dirname, "../../..");
const source = KIT_EXAMPLE_SOURCES["saved-option-sheet"]!;
const outline = [{ x: 0, y: 0 }, { x: 7800, y: 0 }, { x: 7800, y: 5700 }, { x: 0, y: 5700 }];
const apply = (model: ModelState, command: Command): ModelState => {
  const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!result.ok) throw new Error(result.error.message);
  return { ...result.model, revision: asRevision(model.revision + 1) };
};

test("builds an editable option plan, elevation, 3D view and areas on one native sheet", async () => {
  const initial: ModelState = { modelId: "option-works-layoutA", revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, strictProvenance: true } };
  const level = apply(initial, { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 });
  const hard = apply(level, { type: "create_element", kind: "slab", elementId: "option-floor", levelId: "L1",
    placement: { kind: "area", outline }, size: { thicknessMm: 180 } });
  const model = apply(hard, { type: "create_space", spaces: [{ spaceId: "bay", levelId: "L1", number: "1", name: "Review bay", outline }] });
  installFirstPartyAddOns();
  const models = startInMemoryModelServer({ branches: true });
  const actor = agentActor("reviewer", "native-option-proof", "Review coordinator");
  const open = (modelId: string) => AgentSession.open({ url: models.url, token: "local", modelId, actor, socketFactory: models.socketFactory });
  const host = createLocalHost({ server: models, repoRoot });
  const approve = jest.fn(async () => ({ approved: true as const, by: "reviewer" }));
  const server = createBimToolServer({ host: { ...host, approvals: { mode: "elicitation", decide: approve } }, schemas: LOCAL_SCHEMAS });
  const client = new Client({ name: "option-sheet-proof", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  const call = async (name: string, args: Record<string, unknown>) => {
    const reply = await client.callTool({ name, arguments: args });
    return JSON.parse((reply.content as { text: string }[])[0]!.text);
  };
  const sessions: AgentSession[] = [];
  try {
    await models.seed(model);
    await Promise.all([server.connect(b), client.connect(a)]);
    const main = await open(model.modelId);
    sessions.push(main);
    const branch = await main.request({ type: "branch_create", name: "Reviewed option A" });
    const sibling = await main.request({ type: "branch_create", name: "Unreviewed option B" });
    if (branch.type !== "branch_saved" || sibling.type !== "branch_saved") throw new Error("Could not create native test branches");
    const modelId = branch.branch.modelId;
    const option = await open(modelId);
    sessions.push(option);
    const save = async (name: string) => {
      const pin = await option.request({ type: "version_save", name });
      if (pin.type !== "version_saved") throw new Error("Could not save an option version");
      return { revision: pin.version.revision, versionId: pin.version.versionId };
    };
    const savedOption = await save("Reviewed floor layout");
    const otherPinSameRevision = await save("Unreviewed named pin");
    const before = (await models.head(modelId))!;
    const script = { source };
    expect(await call("bim_check_output", { script })).toMatchObject({ findings: [] });
    const run = (revision: number, targetModelId = modelId) => call("bim_run_script", { model_id: targetModelId, script,
      values: { modelId, revision: String(revision), versionId: savedOption.versionId, option: "Service option", floor: "option-floor" } });
    expect((await models.head(sibling.branch.modelId))?.revision).toBe(before.revision);
    for (const result of [await run(before.revision + 1), await run(before.revision, sibling.branch.modelId)]) {
      expect(result).toMatchObject({ status: "reported", report: [{ value: { state: "not_staged" } }] });
    }
    const preview = await run(before.revision);
    if (preview.status !== "previewed") throw new Error(JSON.stringify(preview));
    expect((await models.head(modelId))?.elements).toEqual(before.elements);
    expect(approve).not.toHaveBeenCalled();
    const staged = preview.report[0].value;
    expect(staged).toMatchObject({ state: "staged", modelId, baseRevision: before.revision });
    expect(await call("bim_apply_output", preview.apply_with.args)).toMatchObject({ status: "saved" });
    expect(approve).toHaveBeenCalledTimes(1);
    const documented = await save("Reviewed branch with draft documentation");
    const reader = { confirmedModel: () => option.model(), request: option.request.bind(option) };
    const exact = { modelId, option: savedOption, documented, sheetId: staged.sheetId, views: staged.views };
    const exactSpec = { ...exact, documentationNoteId: staged.documentationNoteId };
    const pinned = await readSavedOptionSheet(reader, exactSpec);
    expect(pinned).toMatchObject({ state: "read", sheet: { title: "Service option - design review" }, documentationNoteId: staged.documentationNoteId });
    expect(await readSavedOptionSheet(reader, exact)).toMatchObject({ state: "not_available" });
    expect(await readSavedOptionSheet(reader, { ...exact, option: otherPinSameRevision, documentationNoteId: staged.documentationNoteId }))
      .toMatchObject({ state: "not_available", reason: expect.stringMatching(/draft provenance note/) });
    expect(await option.edit({ type: "set_sheet_properties", sheetId: staged.sheetId, name: "Later editable title" },
      { idempotencyKey: "later-title" })).toMatchObject({ status: "saved" });
    expect(await readSavedOptionSheet(reader, exactSpec)).toEqual(pinned);
    const landed = (await models.head(modelId))!;
    expect((await models.head(model.modelId))?.elements).toEqual(model.elements);
    const all = Object.values(landed.elements);
    const sheet = all.find((row) => row.kind === "sheet");
    const views = all.filter((row) => row.kind === "view");
    const placements = all.filter((row) => row.kind === "viewport");
    expect(sheet).toMatchObject({ number: "O-101", title: "Later editable title" });
    expect(views.map(({ viewType }) => viewType).sort()).toEqual(["elevation", "floor_plan", "schedule", "three_d"]);
    expect(placements.map(({ viewId }) => viewId).sort()).toEqual(views.map(({ id }) => id).sort());
    expect(placements.every(({ sheetId }) => sheetId === sheet?.id)).toBe(true);
    for (const [id, original] of Object.entries(before.elements)) expect(landed.elements[id]).toEqual(original);
    expect(landed.connections).toEqual(before.connections);
    if (!sheet) throw new Error("Missing native review sheet");
    const svg = sceneToSvg(buildSheetSceneFor(landed, sheet.id, { projectName: "Synthetic branch" }));
    for (const text of ["Service option - Plan", "Service option - South elevation", "Service option - 3D", "Service option - Areas", "Review bay"]) {
      expect(svg.toUpperCase()).toContain(text.toUpperCase());
    }
    expect(svg).toContain("479 ft²");
    expect(svg).toContain("NOT ISSUED");
  } finally {
    sessions.forEach((session) => session.close());
    await client.close();
    host.dispose();
    await models.close();
  }
}, 120_000);
