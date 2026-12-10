/**
 * @jest-environment node
 *
 * O08: the "Supplied CSV values into a schedule" recipe runs as one script
 * through bim_run_script → bim_apply_output. Of four chosen lines, two apply
 * (2.5 m and 96 in, stored in the field unit, m), the blank one changes nothing and the unknown mark is
 * reported, not guessed. Real local script runner, in-memory model server.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { KIT_RECIPES, kitExample } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, type LocalModelServer } from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");
type Body = Record<string, unknown>;

function bodyOf(result: unknown): Body {
  const text = (result as { content?: { text?: string }[] }).content?.[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

describe("O08: supplied CSV values into a schedule", () => {
  let models: LocalModelServer;
  let client: Client;

  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    client = new Client({ name: "schedule-csv", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
  });
  afterAll(async () => {
    await client.close();
    await models.close();
  });

  it("applies the two readable chosen lines and reports the blank and the unknown mark", async () => {
    const source = KIT_RECIPES.find((r) => r.name === "Supplied CSV values into a schedule")?.example;
    if (!source) throw new Error("No recipe.");
    const modelId = "schedule-csv-recipe";
    const empty: ModelState = { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    await models.seed(empty);
    const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
    const preview = await call("bim_run_script", { model_id: modelId, script: { source, reads: { levels: true, kinds: ["part", "part_type", "view"] } } });
    expect(preview.status).toBe("previewed");
    expect(preview.label).toBe("2 CSV lines applied");
    const report = JSON.stringify(preview.report);
    for (const status of ['"status":"applied"', '"status":"nothing_to_apply"', '"status":"no_row"', '"basis":"supplied"']) expect(report).toContain(status);
    const applied = await call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    expect(applied).toMatchObject({ status: "saved" });
    const m = await models.head(modelId);
    const byMark = new Map(Object.values(m?.elements ?? {}).filter((e) => e.kind === "part").map((p) => [(p as unknown as { mark: string }).mark, (p as unknown as { values: Record<string, number> }).values]));
    expect(byMark.get("B-1")?.run_length).toBe(2.5);
    expect(byMark.get("B-2")?.run_length).toBeUndefined();
    expect(byMark.get("B-3")?.run_length).toBeCloseTo(2.4384, 9);
  }, 120_000);

  it("does not apply an old CSV preview after its saved destination value changes", async () => {
    const source = kitExample("schedule-csv-handoff")?.source;
    if (!source) throw new Error("No worked CSV example.");
    const model_id = "schedule-csv-stale";
    await models.seed({ modelId: model_id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS });
    const call = async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args }));
    const apply = (preview: Body) => call("bim_apply_output", (preview.apply_with as { args: Body }).args);
    const seed = await call("bim_run_script", { model_id, script: { source }, values: { applyRows: false } });
    expect(seed.status).toBe("previewed");
    expect(await apply(seed)).toMatchObject({ status: "saved" });
    const csv = await call("bim_run_script", { model_id, script: { source }, values: { prepare: false } });
    expect(csv.status).toBe("previewed");
    const concurrent = await call("bim_run_script", { model_id, script: { source: `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { kinds: ["part", "part_type"] }, parameters: {}, run(ctx) {
  ctx.edit({ type: "set_parameters", id: "example-csv-part-1", scope: "instance", values: { example_csv_run_length: 7 } });
} });` } });
    expect(concurrent.status).toBe("previewed");
    expect(await apply(concurrent)).toMatchObject({ status: "saved" });
    const latest = await models.head(model_id);
    expect(await apply(csv)).toMatchObject({ status: "stale_preview", nothing_changed: true });
    expect(await models.head(model_id)).toBe(latest);
  }, 120_000);
});
