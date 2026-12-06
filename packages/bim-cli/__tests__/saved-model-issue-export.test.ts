/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createBimToolServer, LOCAL_SCHEMAS } from "@permitzip/bim-mcp";
import { createLocalHost, startInMemoryModelServer, starterModel } from "@permitzip/bim-mcp/local";
import { AgentSession, agentActor } from "@permitzip/bim-sync";
import { savedModelIssueCheck } from "../src/check-profile";
import { runMutiny, type MutinyIo } from "../src/cli";
import { modelFileText } from "../src/model-file";

type Body = Record<string, unknown>;
const digest = (s: string) => createHash("sha512").update(s).digest("hex");
const profile = JSON.stringify({ schema: "mutiny.check-profile/v1", id: "fixture-firm", revision: 1, layer: "firm",
  stages: { issue: [{ rule: "view-shows-nothing", version: 1, severityFloor: "error" }] } });
const request = 'ctx.export({ target: "ifc", scope: { kind: "model" }, label: "Exact approved revision", fileName: "review.ifc" });';
const script = (code: string) => `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run(ctx) { ${code} ${request} } });`;

const good = script('ctx.edit({ type: "create_level", levelId: "review-level", name: "Review Storey", elevationMm: 3000 });');
const blocked = script('ctx.edit({ type: "create_view", viewId: "empty", name: "Empty plan", viewType: "floor_plan", props: { level: "Level 1" }, crop: { min: { x: 0, y: 0 }, max: { x: 7000, y: 6000 } } });');
const argsOf = (preview: Body) => (preview.apply_with as { args: Body }).args;

function inputs(readFile: MutinyIo["readFile"]): MutinyIo {
  return { repoRoot: resolve(__dirname, "../../.."), readFile, readFileIfExists: async () => null,
    writeFile: async () => { throw new Error("Unplanned file write"); },
    stdout: () => undefined, stderr: () => undefined };
}

test("checks exact saved revisions before read-only and approved model exports, never during an editing preview", async () => {
  installFirstPartyAddOns();
  const scratch = await mkdtemp(join(tmpdir(), "mutiny-script-issue-"));
  const exportsDir = join(scratch, "exports");
  const modelId = "issue-" + randomUUID();
  await mkdir(exportsDir);
  const models = startInMemoryModelServer({ seededModelsOnly: true });
  const initial = starterModel(modelId);
  await models.seed(initial);
  let profileBytes = profile;
  const io = inputs(async () => Buffer.from(profileBytes));
  const configured = await savedModelIssueCheck(io, { firm: "pinned-firm.json", firmHash: digest(profile) });
  const observed: number[] = [];
  let advanceBeforeWrite = false;
  const host = createLocalHost({ server: models, repoRoot: io.repoRoot, exportsDir,
    preIssueModelExport: async (model) => {
      observed.push(model.revision);
      const result = await configured(model);
      if (advanceBeforeWrite) {
        const other = await AgentSession.open({ url: models.url, token: "local", modelId,
          actor: agentActor("operator", "independent-change", "Synthetic independent agent"), socketFactory: models.socketFactory });
        try {
          expect(await other.edit({ type: "create_level", levelId: "parallel", name: "Parallel Storey", elevationMm: 7000 },
            { idempotencyKey: "advance-during-issue-check" })).toMatchObject({ status: "saved" });
        } finally { other.close(); }
      }
      return result;
    } });
  const mcp = createBimToolServer({ host, schemas: LOCAL_SCHEMAS });
  const client = new Client({ name: "issue-gate-proof", version: "1.0.0" }, { capabilities: { elicitation: {} } });
  let prompts = 0;
  client.setRequestHandler(ElicitRequestSchema, async () => { prompts++; return { action: "accept", content: { approve: true } }; });
  const [a, b] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([client.connect(a), mcp.connect(b)]);
    async function call(name: string, args: Body): Promise<Body> {
      const result = await client.callTool({ name, arguments: args });
      const first = (result.content as { text?: string }[] | undefined)?.[0]?.text;
      if (!first) throw new Error("Missing tool response");
      return JSON.parse(first) as Body;
    }
    const preview = (source: string) => call("bim_run_script", { model_id: modelId, script: { source } });
    const goodPreview = await preview(good);
    expect(goodPreview).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval" } });
    expect(observed).toEqual([]);
    expect(await readdir(exportsDir)).toEqual([]);
    const ready = await call("bim_apply_output", argsOf(goodPreview));
    expect(ready).toMatchObject({ status: "saved", revision: 1, exported_files: [{ revision: 1 }] });
    const file = (ready.exported_files as { file_path: string; sha256: string }[])[0]!;
    const bytes = await readFile(file.file_path);
    expect(bytes.toString("utf8")).toContain("Review Storey");
    expect(createHash("sha256").update(bytes).digest("hex")).toBe(file.sha256);
    expect(observed).toEqual([1]);
    expect(prompts).toBe(1);
    const files = await readdir(join(exportsDir, modelId));
    expect(files).toHaveLength(1);

    profileBytes += " ";
    const stale = await preview(script(""));
    expect(stale).not.toHaveProperty("exported_files");
    expect(stale.export_note).toMatch(/pinned issue profiles/);
    expect(observed).toEqual([1, 1]);
    expect(await readdir(join(exportsDir, modelId))).toEqual(files);

    profileBytes = profile;
    advanceBeforeWrite = true;
    const concurrent = await preview(script(""));
    advanceBeforeWrite = false;
    expect(concurrent.export_note).toMatch(/exact saved revision is no longer/);
    expect(concurrent).not.toHaveProperty("exported_files");
    expect(await readdir(join(exportsDir, modelId))).toEqual(files);
    expect((await models.head(modelId))?.revision).toBe(2);

    const candidate = await preview(blocked);
    expect(candidate).toMatchObject({ status: "previewed", export_manifest: { status: "pending_approval" } });
    expect(observed).toEqual([1, 1, 1]);
    const withheld = await call("bim_apply_output", argsOf(candidate));
    expect(withheld).toMatchObject({ status: "saved", revision: 3, export_note: expect.stringMatching(/revision 3 has 1 blocking/) });
    expect(withheld).not.toHaveProperty("exported_files");
    expect((await models.head(modelId))?.elements.empty?.kind).toBe("view");
    expect(await readdir(join(exportsDir, modelId))).toEqual(files);
    expect(observed).toEqual([1, 1, 1, 3]);
    expect(prompts).toBe(2);

    const blockedRead = await preview(script(""));
    expect(blockedRead.export_note).toMatch(/revision 3 has 1 blocking/);
    expect(blockedRead).not.toHaveProperty("exported_files");
    expect(await readdir(join(exportsDir, modelId))).toEqual(files);
    expect(prompts).toBe(2);
  } finally { await client.close(); await models.close(); await rm(scratch, { recursive: true, force: true }); }
}, 120_000);

test("validates the opt-in mcp file and hash before it starts a server", async () => {
  const io = inputs(async (name) => {
    if (name === "profile.json") return Buffer.from(profile + " ");
    if (name === "model.json") return Buffer.from(modelFileText(starterModel("preflight")));
    throw new Error("Unexpected read");
  });
  const errors: string[] = [];
  expect(await runMutiny(["mcp", "model.json", "--issue-firm-profile", "profile.json", "--issue-firm-sha512", digest(profile)],
    { ...io, stderr: (line) => errors.push(line) })).toBe(1);
  expect(errors.join(" ")).toMatch(/bytes do not match/);
});
