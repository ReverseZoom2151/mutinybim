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
});
