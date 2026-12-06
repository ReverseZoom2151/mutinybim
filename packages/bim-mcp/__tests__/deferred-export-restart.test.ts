/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { AgentSession, agentActor } from "@permitzip/bim-sync";

type Body = Record<string, unknown>;
type FileReceipt = { readonly file_path: string; readonly revision: number; readonly sha256: string };
const argsOf = (preview: Body) => (preview.apply_with as { args: Body }).args;
const modelId = "restart-export-proof";
const approvedLevel = "Research Approved Storey";
const script = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) {
  ctx.label("Add one synthetic reviewed storey and export IFC");
  ctx.edit({ type: "create_level", levelId: "review-approved-level", name: "${approvedLevel}", elevationMm: 3600 });
  ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Approved native storey", fileName: "approved.ifc" });
} });`;
const readOnly = `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: {}, parameters: {}, run(ctx) {
  ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Saved model after restart", fileName: "after-restart.ifc" });
} });`;

async function start(modelFile: string, exportsDir: string) {
  const models = startInMemoryModelServer({ seededModelsOnly: true, onCommit: (saved) => writeFile(modelFile, JSON.stringify(saved)) });
  await models.seed(JSON.parse(await readFile(modelFile, "utf8")) as ModelState);
  const local = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "ask", exportsDir });
  const server = createBimToolServer({ host: local, schemas: LOCAL_SCHEMAS });
  const client = new Client({ name: "export-restart-proof", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  let prompts = 0;
  client.setRequestHandler(ElicitRequestSchema, async () => { prompts += 1; return { action: "accept", content: { approve: true } }; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(b), client.connect(a)]);
  return {
    models,
    prompts: () => prompts,
    async call(name: string, args: Body): Promise<Body> {
      const result = await client.callTool({ name, arguments: args });
      const first = (result.content as { text?: string }[] | undefined)?.[0]?.text;
      if (!first) throw new Error("Missing tool response.");
      return JSON.parse(first) as Body;
    },
    async close() { await client.close(); await models.close(); },
  };
}

async function verifiedFile(answer: Body, revision: number) {
  const files = answer.exported_files as FileReceipt[];
  expect(files).toHaveLength(1);
  const file = files[0]!;
  expect(file.revision).toBe(revision);
  const bytes = await readFile(file.file_path);
  expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
  expect(bytes.toString("utf8")).toContain(approvedLevel);
  return file;
}

test("restart discards unsaved and consumed export reviews, and read-only reopens the exact saved revision", async () => {
  installFirstPartyAddOns();
  const scratch = await mkdtemp(join(tmpdir(), "mutiny-restart-export-"));
  const file = join(scratch, "model.json");
  const exportsDir = join(scratch, "exports");
  await mkdir(exportsDir);
  const original = JSON.stringify(starterModel(modelId));
  await writeFile(file, original);
  let current: Awaited<ReturnType<typeof start>> | undefined;
  const preview = (host: Awaited<ReturnType<typeof start>>) => host.call("bim_run_script", { model_id: modelId, script: { source: script } });
  try {
    current = await start(file, exportsDir);
    const kept = await preview(current);
    expect(kept).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval", base_revision: 0 } });
    expect(kept).not.toHaveProperty("exported_files");
    expect(await readdir(exportsDir)).toEqual([]);
    expect(await readFile(file, "utf8")).toBe(original);
    const old = argsOf(kept);
    await current.close();

    current = await start(file, exportsDir);
    const lost = await current.call("bim_apply_output", old);
    expect(lost.status).not.toBe("saved");
    expect(lost).not.toHaveProperty("exported_files");
    expect(current.prompts()).toBe(0);
    expect(await readdir(exportsDir)).toEqual([]);
    expect(await readFile(file, "utf8")).toBe(original);

    const stale = argsOf(await preview(current));
    const other = await AgentSession.open({ url: current.models.url, token: "local", modelId,
      actor: agentActor("operator", "independent-change", "Synthetic independent agent"), socketFactory: current.models.socketFactory });
    try {
      expect(await other.edit({ type: "create_level", levelId: "parallel", name: "Independent Storey", elevationMm: 7200 },
        { idempotencyKey: "advance-native-revision" })).toMatchObject({ status: "saved" });
    } finally { other.close(); }
    const advanced = await readFile(file, "utf8");
    const refused = await current.call("bim_apply_output", stale);
    expect(refused).toMatchObject({ status: "stale_preview" });
    expect(current.prompts()).toBe(0);
    expect(await readdir(exportsDir)).toEqual([]);
    expect(await readFile(file, "utf8")).toBe(advanced);

    const accepted = argsOf(await preview(current));
    const saved = await current.call("bim_apply_output", accepted);
    expect(saved).toMatchObject({ status: "saved", revision: 2 });
    expect(current.prompts()).toBe(1);
    const first = await verifiedFile(saved, 2);
    const committed = await readFile(file, "utf8");
    expect(JSON.parse(committed).elements["review-approved-level"].name).toBe(approvedLevel);
    const outputFolder = join(exportsDir, modelId);
    const once = await readdir(outputFolder);
    expect(once).toHaveLength(1);
    await current.close();

    current = await start(file, exportsDir);
    expect((await current.call("bim_apply_output", accepted)).status).not.toBe("saved");
    expect(current.prompts()).toBe(0);
    expect(await readdir(outputFolder)).toEqual(once);
    const reported = await current.call("bim_run_script", { model_id: modelId, script: { source: readOnly } });
    expect(reported).toMatchObject({ status: "reported" });
    expect(current.prompts()).toBe(0);
    const fromSaved = await verifiedFile(reported, 2);
    expect(fromSaved.file_path).not.toBe(first.file_path);
    expect(await readdir(outputFolder)).toHaveLength(2);
    expect(await readFile(file, "utf8")).toBe(committed);
  } finally { await current?.close(); await rm(scratch, { recursive: true, force: true }); }
}, 150_000);
