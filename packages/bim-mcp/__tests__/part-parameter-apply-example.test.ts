/**
 * @jest-environment node
 *
 * B05: the worked example for parts.applyParameterDefinitions runs as one
 * script through bim_run_script → bim_apply_output, adds the two new
 * definitions to the saved type and leaves the placed part's stored values as
 * they were. Real local script runner, in-memory model server.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { KIT_ENTRIES } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, type LocalModelServer } from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const text = (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

describe("B05: the parts.applyParameterDefinitions worked example", () => {
  let models: LocalModelServer;
  let client: Client;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "part-parameter-apply", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  });
  afterAll(async () => {
    await client.close();
    await models.close();
  });

  it("adds the two named definitions in one approved edit; the placed part keeps its value", async () => {
    const source = KIT_ENTRIES.find((e) => e.name === "parts.applyParameterDefinitions")?.example;
    if (!source) throw new Error("No worked example.");
    const modelId = "parameter-apply-example";
    const empty: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    await models.seed(empty);
    const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
    const preview = await call("bim_run_script", { model_id: modelId, script: { source, reads: { levels: true, kinds: ["part", "part_type"] } } });
    expect(preview.status).toBe("previewed");
    const report = JSON.stringify(preview.report);
    expect(report).toContain('"placedPartValues":"unchanged"');
    expect(report).toContain('"typeValueCarried":true');
    const applied = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(applied).toMatchObject({ status: "saved" });
    const m = await models.head(modelId);
    const type = m?.elements["demo.portable_box"] as unknown as { definition: PartTypeDefinition };
    expect(type.definition.instanceParams.map((p) => p.name)).toEqual(["setting", "review_tag"]);
    expect(type.definition.typeParams.map((p) => p.name)).toEqual(["rated_power"]);
    const part = Object.values(m?.elements ?? {}).find((e) => e.kind === "part") as unknown as { values: Record<string, unknown> };
    expect(part.values).toEqual({ setting: 15 });
  }, 120_000);
  it("uses G-443 under strict provenance and writes only the selected definition fields", async () => {
    const source = KIT_ENTRIES.find((e) => e.name === "parts.applyParameterDefinitions")?.example;
    if (!source) throw new Error("No worked example.");
    const modelId = "parameter-apply-g443";
    const saved = createShowcaseDemoModel(modelId);
    expect(saved.settings.strictProvenance).toBe(true);
    await models.seed(saved);
    const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
    const preview = await call("bim_run_script", { model_id: modelId, script: { source } });
    expect(preview).toMatchObject({ status: "previewed", changes: { edits: 1, deletes: 0 } });
    expect(await models.head(modelId)).toEqual(saved);
    const applied = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(applied).toMatchObject({ status: "saved" });
    const after = await models.head(modelId);
    if (!after) throw new Error("Showcase model is unavailable.");
    const beforeType = saved.elements["demo.portable_box"];
    const afterType = after.elements["demo.portable_box"];
    if (beforeType?.kind !== "part_type" || afterType?.kind !== "part_type") throw new Error("Missing Showcase part type.");
    const b = beforeType.definition;
    expect(afterType.definition).toEqual({ ...b,
      instanceParams: [...b.instanceParams, { name: "review_tag", label: "Review tag", kind: "text" }],
      typeParams: [...b.typeParams, { name: "rated_power", label: "Rated power", kind: "number", unit: "kw" }],
      typeValues: { ...b.typeValues, rated_power: 2 },
    });
    for (const [id, record] of Object.entries(saved.elements)) if (id !== beforeType.id) expect(after.elements[id]).toEqual(record);
    expect(after.connections).toEqual(saved.connections);
    expect(after.settings).toEqual(saved.settings);

    const rerun = await call("bim_run_script", { model_id: modelId, script: { source } });
    expect(rerun).toMatchObject({ status: "stopped", message: expect.stringMatching(/already on demo.portable_box/) });
    expect(await models.head(modelId)).toEqual(after);
  }, 120_000);

  it("cannot use definition staging to bypass a determination protecting a placed type", async () => {
    const modelId = "parameter-apply-protected";
    const saved = createShowcaseDemoModel(modelId);
    await models.seed(saved);
    const source = [
      'import { defineScript, parts } from "@permitzip/bim-script";',
      'export default defineScript({kind:"layout", reads:{all:true}, run(ctx){',
      'const part = ctx.model.get("p443-protected-box"); const old = ctx.model.get(part.typeId);',
      'const definition = { ...old.definition, instanceParams: [...old.definition.instanceParams, { name:"portable_review_note", label:"Portable review note", kind:"text" }] };',
      'ctx.note({publicNote:"Attempt to add a selected definition without altering the protected rating."});',
      'parts.applyParameterDefinitions(ctx, { typeId:old.id, sourceJson:JSON.stringify({id:"portable.pump",key:old.id,name:"Pump",revision:2,definition}), names:["portable_review_note"] });',
      '}});',
    ].join("\n");
    const result = bodyOf(await client.callTool({ name: "bim_run_script", arguments: { model_id: modelId, script: { source } } }));
    expect(result).toMatchObject({
      status: "stopped",
      blocking_decisions: expect.arrayContaining([expect.objectContaining({ id: "det-g443-protected-box", subjectId: "p443-protected-box" })]),
    });
    expect(await models.head(modelId)).toEqual(saved);
  }, 120_000);
});
