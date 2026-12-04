/**
 * @jest-environment node
 *
 * Scripts from an outside assistant over /mcp, and what survives a restart.
 *
 * - The rooftop unit recipe end to end: the assistant reads the reference
 *   (scripts ready), checks the starter part script, previews it (nothing
 *   saved) and saves its part types after the person approves in the
 *   assistant's own box.
 * - A layout script: preview changes nothing; bim_apply_output waits for the
 *   person on the approvals page and lands when they approve. A model shared
 *   view-only previews but never lands, and nobody is asked.
 * - A restart: the assistant's session carries on (with the family it turned
 *   on) and a change approved after the restart still lands.
 * - A script is sent once: the preview names it by id, and the id still lands
 *   after a restart, in a new session of the same person, and for nobody
 *   else (kept scripts live in the account database).
 *
 * The runner here is the open local one (this test runs on any computer);
 * the sealed box it runs in on the server is script-sandbox.test.ts.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ElicitRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { canonicalJson } from "@permitzip/bim-kernel";
import { toolFamily } from "@permitzip/bim-mcp";
import { RUNNER_CONTRACT, starterScriptItems } from "@permitzip/bim-script";
import { LocalScriptRunner } from "@permitzip/bim-script-runner/local";
import { shareByInvitation } from "../__fixtures__/invitation";
import { createApp, type App } from "../src/app";
import { APPROVAL_KEEP_MS } from "../src/assistant-approvals";
import { HOSTED_PROJECT_ID } from "../src/assistant-tools";
import type { WebConfig } from "../src/config";
import { localScripts, type HostedScripts } from "../src/script-sandbox";

const REPO_ROOT = path.resolve(__dirname, "../../..");
const REDIRECT = "https://assistant.example/oauth/callback";
const EDIT_FAMILY = toolFamily("bim_create_level") ?? "";
const scripts: HostedScripts = localScripts(new LocalScriptRunner({ repoRoot: REPO_ROOT }));

const canonicalSha256 = (fields: object): string => createHash("sha256").update(canonicalJson(fields)).digest("hex");

let dataDir = "";
let port = 0;
let app: App | null = null;
let base = "";

function config(p: number): WebConfig {
  return { port: p, host: "127.0.0.1", origin: `http://127.0.0.1:${p}`, dataDir, modelLimit: 5, signupOpen: true, providers: [], quote: null, secure: false };
}

async function start(backend: HostedScripts = scripts): Promise<void> {
  if (!port) {
    const probe = createApp(config(0), { editor: false, scripts });
    await new Promise<void>((resolve) => probe.server.listen(0, "127.0.0.1", resolve));
    const address = probe.server.address();
    if (!address || typeof address === "string") throw new Error("no port");
    port = address.port;
    await probe.close();
  }
  app = createApp(config(port), { editor: false, approvalWaitMs: 1_500, scripts: backend });
  await app.listen();
  base = `http://127.0.0.1:${port}`;
}

async function restart(backend: HostedScripts = scripts): Promise<void> {
  await app!.close();
  await start(backend);
  // A read of healthz also lets the local fetch pool drop the closed connection.
  const health = () => fetch(base + "/healthz");
  const ready = await health().catch((err: unknown) => {
    if (!String(err).includes("fetch failed")) throw err;
    return health();
  });
  expect(ready.status).toBe(200);
  await ready.json();
}

async function post(pathname: string, form: Record<string, string>, cookie = ""): Promise<Response> {
  return fetch(`${base}${pathname}`, { method: "POST", redirect: "manual", headers: { origin: base, cookie, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString() });
}

async function signUp(email: string, name: string): Promise<string> {
  const response = await post("/signup", { name, email, password: "correct-horse" });
  const cookie = (response.headers.get("set-cookie") ?? "").match(/mutinybim_session=[^;]+/)?.[0];
  if (!cookie) throw new Error("no session cookie");
  return cookie;
}

async function makeModel(cookie: string, name: string): Promise<string> {
  const response = await post("/models", { name, start: "blank" }, cookie);
  const id = response.headers.get("location")?.match(/\/m\/([a-z0-9-]+)/)?.[1];
  if (!id) throw new Error("no model id");
  return id;
}

/** Registers "Test Assistant", the person allows it, and the code is swapped for an access token. */
async function signInAssistant(cookie: string): Promise<string> {
  const registered = (await (await fetch(`${base}/oauth/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Test Assistant", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none" }) })).json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const resource = `${base}/mcp`;
  const params = new URLSearchParams({ response_type: "code", client_id: registered.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: "S256", state: "s", scope: "models", resource });
  const allowed = await post("/oauth/authorize", { request: params.toString(), decision: "allow" }, cookie);
  const code = new URL(allowed.headers.get("location") ?? "").searchParams.get("code") ?? "";
  const token = await fetch(`${base}/oauth/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: registered.client_id, code_verifier: verifier, resource }).toString() });
  return ((await token.json()) as { access_token: string }).access_token;
}

async function connect(access: string, elicit?: (message: string) => "accept" | "decline"): Promise<Client> {
  const client = new Client({ name: "test-assistant", version: "1.0.0" }, elicit ? { capabilities: { elicitation: {} } } : {});
  if (elicit) {
    client.setRequestHandler(ElicitRequestSchema, async (request) => (elicit(String(request.params.message)) === "accept" ? { action: "accept", content: { approve: true } } : { action: "decline" }));
  }
  await client.connect(new StreamableHTTPClientTransport(new URL("/mcp", base), { requestInit: { headers: { authorization: `Bearer ${access}` } } }));
  return client;
}

type Body = Record<string, unknown>;

async function call(client: Client, name: string, args: Body): Promise<Body> {
  const result = await client.callTool({ name, arguments: args });
  const text = ((result as { content?: { text?: string }[] }).content ?? []).map((c) => c.text ?? "").join("\n");
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

async function waitingApproval(cookie: string): Promise<string> {
  for (let i = 0; i < 60; i += 1) {
    const id = (await (await fetch(`${base}/approvals`, { headers: { cookie } })).text()).match(/\/approvals\/([0-9a-f-]{36})"/)?.[1];
    if (id) return id;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("no approval request appeared");
}

const LEVEL_SCRIPT = (id: string, name: string, mm: number) =>
  [
    'import { defineScript } from "@permitzip/bim-script";',
    "export default defineScript({",
    '  kind: "layout",',
    "  reads: { levels: true },",
    "  parameters: {},",
    "  run(ctx) {",
    `    ctx.edit({ type: "create_level", levelId: "${id}", name: "${name}", elevationMm: ${mm} });`,
    "  },",
    "});",
    "",
  ].join("\n");

beforeEach(async () => {
  dataDir = await mkdtemp(path.join(os.tmpdir(), "mutinybim-web-scripts-"));
  port = 0;
  await start();
});

afterEach(async () => {
  await app?.close();
  app = null;
  await rm(dataDir, { recursive: true, force: true });
});

test("the rooftop unit recipe through /mcp: reference, check, preview, then saved after the person approves", async () => {
  const cookie = await signUp("sam@example.com", "Sam Example");
  const access = await signInAssistant(cookie);
  const asked: string[] = [];
  const client = await connect(access, (message) => (asked.push(message), "accept"));
  const rtu = starterScriptItems().find((s) => s.key === "starter.rooftop_unit");
  if (!rtu) throw new Error("no rooftop unit starter");
  const script = { source: rtu.source, reads: rtu.manifest.reads };

  const reference = await call(client, "bim_script_reference", { search: "rooftop unit" });
  expect(JSON.stringify(reference.hits)).toContain("Rooftop unit");
  expect((await call(client, "bim_script_reference", {})).script_machine).toEqual({ ready: true });
  expect(await call(client, "bim_check_output", { script })).toMatchObject({ status: "ok", findings: [] });

  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, script });
  expect(preview).toMatchObject({ status: "previewed", kind: "part_types" });
  expect(asked).toEqual([]);
  const args = { ...(preview.apply_with as { args: Body }).args, save_as: { key: "sample.rooftop_unit", name: "Rooftop unit", version: "1.0.0" } };
  const saved = await call(client, "bim_save_part_type", args);
  expect(saved).toMatchObject({ status: "saved", script: { key: "sample.rooftop_unit", result: "saved" } });
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("Test Assistant");
  await client.close();
}, 120_000);

test("a layout script: preview changes nothing, apply waits for the person on the approvals page; view-only never lands", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const levels = async () => Object.values((await app?.models.head(modelId))?.elements ?? {}).filter((e) => e.kind === "level").length;
  const client = await connect(await signInAssistant(sam));
  const script = { source: LEVEL_SCRIPT("level-2", "Level 2", 4000), reads: { levels: true } };

  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script });
  expect(preview).toMatchObject({ status: "previewed", kind: "edits", changes: { creates: 1, edits: 0, deletes: 0 } });
  expect(await levels()).toBe(1);
  // The script is sent once: the preview names it by id and doesn't send its text back.
  expect(JSON.stringify(preview)).not.toContain("defineScript");
  expect((preview.apply_with as { args: Body }).args.script).toEqual({ id: preview.script_id });

  const applying = call(client, "bim_apply_output", (preview.apply_with as { args: Body }).args);
  const id = await waitingApproval(sam);
  expect(await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: sam } })).text()).toContain("Sample Warehouse");
  // The list names the model, never its id.
  const listed = await (await fetch(`${base}/approvals`, { headers: { cookie: sam } })).text();
  expect(listed).toContain("1 new, 0 changed, 0 deleted, in “Sample Warehouse”");
  expect(listed).not.toContain(modelId);
  await post(`/approvals/${id}`, { decision: "approve" }, sam);
  expect(await applying).toMatchObject({ status: "saved" });
  // Approved while the assistant's call waited: once that call applied it, the page says so (not "applying it now" for good).
  const applied = await (await fetch(`${base}/approvals/${id}`, { headers: { cookie: sam } })).text();
  expect(applied).toContain("Approved and applied by your assistant.");
  expect(applied).toContain(">Applied<");
  expect(applied).not.toContain("applying it now");
  expect(await levels()).toBe(2);
  expect((await app?.models.head(modelId))?.elements["level-2"]).toMatchObject({ kind: "level", name: "Level 2" });
  await client.close();

  const pat = await signUp("pat@example.com", "Pat Example");
  await shareByInvitation(base, dataDir, { owner: sam, recipient: pat, modelId, email: "pat@example.com", role: "view" });
  const asked: string[] = [];
  const viewer = await connect(await signInAssistant(pat), (message) => (asked.push(message), "accept"));
  const theirs = { source: LEVEL_SCRIPT("level-3", "Level 3", 8000), reads: { levels: true } };
  const viewed = await call(viewer, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: theirs });
  expect(viewed).toMatchObject({ status: "previewed" });
  const refused = await call(viewer, "bim_apply_output", (viewed.apply_with as { args: Body }).args);
  expect(JSON.stringify(refused)).toContain("view-only");
  expect(asked).toEqual([]);
  expect(await levels()).toBe(2);
  await viewer.close();
}, 120_000);

test("after a restart the assistant's session carries on, with its family on, and an approval still lands", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const client = await connect(await signInAssistant(sam));
  expect(await call(client, "bim_enable_pack", { family: EDIT_FAMILY })).toMatchObject({ message: expect.stringContaining("Turned on") });
  const waiting = await call(client, "bim_create_level", { project_id: HOSTED_PROJECT_ID, model_id: modelId, name: "Level 2", elevation_ft: 12 });
  expect(JSON.stringify(waiting)).toContain("awaiting_approval");
  const id = await waitingApproval(sam);

  await app?.close();
  await start();

  // The restart dropped the client's open connection; its next request (a new connection) finds the same session.
  const listed = await client.listTools().catch((err: unknown) => {
    if (!String(err).includes("fetch failed")) throw err;
    return client.listTools();
  });
  expect(listed.tools.map((t) => t.name)).toContain("bim_create_level");
  const page = await (await post(`/approvals/${id}`, { decision: "approve" }, sam)).text();
  expect(page).toContain("Approved and applied");
  expect(Object.values((await app?.models.head(modelId))?.elements ?? {}).filter((e) => e.kind === "level")).toHaveLength(2);
  await client.close();
}, 120_000);

test("a previewed script lands by its id after a restart, in a new session, and only for the person who sent it", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const access = await signInAssistant(sam);
  const client = await connect(access, () => "accept");
  const script = { source: LEVEL_SCRIPT("level-2", "Level 2", 4000), reads: { levels: true } };
  const checked = await call(client, "bim_check_output", { script });
  expect(checked).toMatchObject({ status: "ok" });
  const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { id: checked.script_id } });
  expect(preview).toMatchObject({ status: "previewed", script_id: checked.script_id });
  const args = (preview.apply_with as { args: Body }).args;
  expect(args.script).toEqual({ id: checked.script_id });
  await client.close().catch(() => undefined);

  await app?.close();
  await start();

  // Another person's assistant can't use the id, even on a model shared with them for editing.
  // The restart closed the connections this process keeps open to the app; the first request after it can pick one up and is sent again.
  const pat = await signUp("pat@example.com", "Pat Example").catch((err: unknown) => {
    if (!String(err).includes("fetch failed")) throw err;
    return signUp("pat@example.com", "Pat Example");
  });
  await shareByInvitation(base, dataDir, { owner: sam, recipient: pat, modelId, email: "pat@example.com", role: "edit" });
  const theirs = await connect(await signInAssistant(pat), () => "accept");
  expect(await call(theirs, "bim_apply_output", args)).toMatchObject({ status: "refused", message: expect.stringContaining("That preview has expired"), nothing_changed: true });
  await theirs.close();

  const again = await connect(access, () => "accept");
  expect(await call(again, "bim_apply_output", args)).toMatchObject({ status: "saved" });
  expect((await app?.models.head(modelId))?.elements["level-2"]).toMatchObject({ kind: "level", name: "Level 2" });
  await again.close();
}, 120_000);

test.each([
  { name: "lands the original preview on its branch", advanceBranch: false },
  { name: "refuses the original preview after its branch moves", advanceBranch: true },
])("a deferred script approval across restarts: $name", async ({ advanceBranch }) => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const pat = await signUp("pat@example.com", "Pat Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const access = await signInAssistant(sam);
  const owner = await app!.db.userByEmail("sam@example.com");
  if (!owner) throw new Error("no model owner");
  const host = await app!.models.host(modelId);
  const mainBefore = await host.main.sequencer.head();
  const branch = await host.registry.create({ baseModelId: modelId, name: "Option A", baseRevision: mainBefore.revision, createdBy: owner.id });
  const other = await host.registry.create({ baseModelId: modelId, name: "Option B", baseRevision: mainBefore.revision, createdBy: owner.id });
  const branchHead = (requested: string) => app!.models.headFor(modelId, requested);
  const branchBefore = await branchHead(branch.modelId);
  const otherBefore = await branchHead(other.modelId);
  if (!branchBefore || !otherBefore) throw new Error("no options");

  const script = { source: LEVEL_SCRIPT("approved-level", "Approved Level", 4200), reads: { levels: true } };
  const client = await connect(access);
  let args: Body;
  try {
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: branch.modelId, script });
    expect(preview).toMatchObject({
      status: "previewed", script_id: expect.any(String),
      changes: { creates: 1, edits: 0, deletes: 0 },
    });
    args = (preview.apply_with as { args: Body }).args;
    expect(args).toMatchObject({
      model_id: branch.modelId, base_revision: branchBefore.revision,
      script: { id: preview.script_id }, output_hash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    });
    expect(await app!.db.assistantApprovalsOf(owner.id)).toEqual([]);
    // Let the call return, even though no person has approved yet.
    expect(await call(client, "bim_apply_output", args)).toMatchObject({
      status: "not_approved", nothing_changed: true,
      message: expect.stringContaining("send exactly the same request again"),
    });
    expect(await branchHead(branch.modelId)).toEqual(branchBefore);
  } finally {
    await client.close();
  }
  const id = await waitingApproval(sam);
  const approvalUrl = "/approvals/" + id;
  const row = await app!.db.assistantApproval(id);
  if (!row) throw new Error("no stored approval");
  // Rebuild the versioned binding from the fixture, preview and authenticated owner,
  // not from the production retry-key helper. SQLite need not retain any script text.
  const previewHash = `sha256:${canonicalSha256({
    kind: "verified-script-run", scriptId: (args.script as { id: string }).id,
    sourceHash: `sha256:${canonicalSha256(script)}`, level: null, zone: null, values: {}, selection: [],
  })}`;
  const pins = {
    id, user_id: owner.id, model_id: branch.modelId, kind: "retry", landing: null,
    key: canonicalSha256({
      version: "mutiny-hosted-output-approval/v1", userId: owner.id, projectId: HOSTED_PROJECT_ID,
      target: { baseModelId: modelId, branchId: branch.branchId }, tool: "bim_apply_output", modelId: branch.modelId,
      summary: row.summary, reasons: row.details, baseRevision: branchBefore.revision, previewHash, outputHash: args.output_hash,
    }),
  };
  expect(row).toMatchObject({ ...pins, state: "waiting" });

  await restart();
  expect(await app!.db.assistantApproval(id)).toMatchObject({ ...pins, state: "waiting" });
  // A second signed-in person cannot see the owner's pending request.
  const notTheirs = await fetch(base + approvalUrl, { headers: { cookie: pat } });
  expect(notTheirs.status).toBe(404);
  await notTheirs.text();
  const pending = await fetch(base + approvalUrl, { headers: { cookie: sam } });
  expect(pending.status).toBe(200);
  expect(await pending.text()).toContain("Sample Warehouse");
  const approve = () => post(approvalUrl, { decision: "approve" }, sam);
  // An ordinary double-click is still one decision about this one request.
  const decisions = await Promise.all(advanceBranch ? [approve()] : [approve(), approve()]);
  for (const decision of decisions) {
    expect(decision.status).toBe(200);
    expect(await decision.text()).toContain("Tell your assistant to send it again");
  }
  expect(await app!.db.assistantApprovalsOf(owner.id)).toMatchObject([{ ...pins, state: "approved" }]);
  expect(await branchHead(branch.modelId)).toEqual(branchBefore);

  await restart();
  expect(await app!.db.assistantApproval(id)).toMatchObject({ ...pins, state: "approved" });
  if (advanceBranch) {
    // A separate human edit advances the same branch before the assistant retries.
    const reloaded = await app!.models.host(modelId);
    const served = await reloaded.open(branch.modelId);
    if (!served) throw new Error("no option after restart");
    expect(await served.sequencer.submit({
      idempotencyKey: "human-adds-another-level", baseRevision: branchBefore.revision,
      actor: { id: owner.id, name: owner.display_name, kind: "human" },
      command: { type: "create_level", levelId: "human-level", name: "Human Level", elevationMm: 8000 },
    })).toMatchObject({ status: "committed" });
  }
  const beforeRetry = await branchHead(branch.modelId);
  const retry = await connect(access);
  try {
    if (advanceBranch) {
      const result = await call(retry, "bim_apply_output", args);
      expect(result).toMatchObject({ status: "stale_preview", nothing_changed: true });
      expect(beforeRetry?.elements["human-level"]).toMatchObject({ name: "Human Level" });
      expect(await branchHead(branch.modelId)).toEqual(beforeRetry);
      const current = await call(retry, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: branch.modelId, script: args.script });
      expect(current).toMatchObject({ status: "previewed", apply_with: { args: { base_revision: beforeRetry?.revision } } });
      expect(await branchHead(branch.modelId)).toEqual(beforeRetry);
    } else {
      // Another ordinary preview still cannot consume the approved request.
      const refreshed = await call(retry, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: branch.modelId, script: args.script });
      expect((refreshed.apply_with as { args: Body }).args).toEqual(args);
      expect(await app!.db.assistantApproval(id)).toMatchObject({ ...pins, state: "approved" });
      expect(await branchHead(branch.modelId)).toEqual(branchBefore);

      // Two sessions retry the same, already approved output after reconnecting.
      const duplicate = await connect(access);
      try {
        const results = await Promise.all([call(retry, "bim_apply_output", args), call(duplicate, "bim_apply_output", args)]);
        expect(results.filter((result) => result.status === "saved")).toHaveLength(1);
        expect(results.find((result) => result.status !== "saved")).toMatchObject({ nothing_changed: true });
      } finally {
        await duplicate.close();
      }
      const landed = await branchHead(branch.modelId);
      expect(landed?.revision).toBe(branchBefore.revision + 1);
      expect(landed?.elements["approved-level"]).toMatchObject({ kind: "level", name: "Approved Level", elevationMm: 4200 });
      const { "approved-level": approvedLevel, ...unchanged } = landed?.elements ?? {};
      expect(approvedLevel).toBeDefined();
      expect(unchanged).toEqual(branchBefore.elements);
      expect(landed?.settings).toEqual(branchBefore.settings);
      expect(landed?.connections).toEqual(branchBefore.connections);
      expect(await app!.db.assistantApproval(id)).toMatchObject({ ...pins, state: "landed" });
      const finished = await fetch(base + approvalUrl, { headers: { cookie: sam } });
      expect(await finished.text()).toContain("Approved and sent again by your assistant.");
      const replay = await call(retry, "bim_apply_output", args);
      expect(replay.status).not.toBe("saved");
      expect(replay).toMatchObject({ nothing_changed: true });
      expect(await branchHead(branch.modelId)).toEqual(landed);
    }
  } finally {
    await retry.close();
  }
  expect(await app!.models.head(modelId)).toEqual(mainBefore);
  expect(await branchHead(other.modelId)).toEqual(otherBefore);
}, 120_000);

test.each(["declined", "expired"] as const)("a hosted approval marked %s remains unusable across restarts", async (state) => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const owner = await app!.db.userByEmail("sam@example.com");
  if (!owner) throw new Error("no model owner");
  const access = await signInAssistant(sam);
  const before = await app!.models.head(modelId);
  const client = await connect(access);
  let args: Body;
  try {
    const script = { source: LEVEL_SCRIPT("unapproved-level", "Unapproved Level", 4400), reads: { levels: true } };
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script });
    expect(preview).toMatchObject({ status: "previewed", changes: { creates: 1, edits: 0, deletes: 0 } });
    args = (preview.apply_with as { args: Body }).args;
    expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "not_approved", nothing_changed: true });
  } finally {
    await client.close();
  }
  const id = await waitingApproval(sam);
  const url = "/approvals/" + id;
  expect(await app!.db.assistantApproval(id)).toMatchObject({ state: "waiting" });
  expect(await app!.models.head(modelId)).toEqual(before);

  if (state === "declined") {
    await restart();
    const answer = await post(url, { decision: "decline" }, sam);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toContain("You declined it. Nothing changed.");
  } else {
    const later = Date.now() + APPROVAL_KEEP_MS + 1_000;
    const time = jest.spyOn(Date, "now").mockReturnValue(later);
    try {
      await restart();
      const expired = await fetch(base + url, { headers: { cookie: sam } });
      expect(expired.status).toBe(200);
      expect(await expired.text()).toContain("Nobody approved it within 30 minutes");
    } finally {
      time.mockRestore();
    }
  }

  await restart();
  expect(await app!.db.assistantApproval(id)).toMatchObject({ state, landing: null });
  const retry = await connect(access);
  try {
    expect(await call(retry, "bim_apply_output", args)).toMatchObject({ status: "not_approved", nothing_changed: true });
    const approvals = await app!.db.assistantApprovalsOf(owner.id);
    expect(approvals.find((item) => item.id === id)?.state).toBe(state);
    const waiting = approvals.filter((item) => item.state === "waiting");
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.id).not.toBe(id);
    expect(await app!.models.head(modelId)).toEqual(before);
  } finally {
    await retry.close();
  }
}, 120_000);

test("an approved layout lands only the previewed changes and preserves unrelated model state", async () => {
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const owner = await app!.db.userByEmail("sam@example.com");
  if (!owner) throw new Error("no model owner");
  const host = await app!.models.host(modelId);
  const initial = await host.main.sequencer.head();
  const originalLevel = Object.values(initial.elements).find((element) => element.kind === "level");
  if (!originalLevel) throw new Error("no level in the blank model");
  expect(await host.main.sequencer.submit({
    idempotencyKey: "keep-reference-level", baseRevision: initial.revision,
    actor: { id: owner.id, name: owner.display_name, kind: "human" },
    command: { type: "create_level", levelId: "reference-level", name: "Reference Level", elevationMm: 8000 },
  })).toMatchObject({ status: "committed" });
  const before = await app!.models.head(modelId);
  if (!before) throw new Error("no saved model");
  const files = await app!.db.files.of(modelId);
  const asked: string[] = [];
  const client = await connect(await signInAssistant(sam), (message) => (asked.push(message), "accept"));
  try {
    const update = JSON.stringify({ type: "update_level", levelId: originalLevel.id, name: "Reviewed Ground" });
    const source = LEVEL_SCRIPT("new-review-level", "Reviewed Mezzanine", 4000).replace("\n  },\n", `\n    ctx.edit(${update});\n  },\n`);
    const script = { source, reads: { levels: true } };
    const preview = await call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script });
    expect(preview).toMatchObject({ status: "previewed", kind: "edits", changes: { creates: 1, edits: 1, deletes: 0 } });
    expect(await app!.models.head(modelId)).toEqual(before);
    expect(await app!.db.files.of(modelId)).toEqual(files);
    expect(await app!.db.assistantApprovalsOf(owner.id)).toEqual([]);
    expect(asked).toEqual([]);

    const args = (preview.apply_with as { args: Body }).args;
    expect(await call(client, "bim_apply_output", args)).toMatchObject({ status: "saved" });
    expect(asked).toHaveLength(1);
    const after = await app!.models.head(modelId);
    if (!after) throw new Error("no final model");
    expect(after.revision).toBe(before.revision + 1);
    expect(after.modelId).toBe(before.modelId);
    expect(after.settings).toEqual(before.settings);
    expect(after.connections).toEqual(before.connections);
    const { [originalLevel.id]: edited, "new-review-level": created, ...untouched } = after.elements;
    const { [originalLevel.id]: prior, ...unrelated } = before.elements;
    expect(untouched).toEqual(unrelated);
    expect(created).toMatchObject({ kind: "level", name: "Reviewed Mezzanine", elevationMm: 4000 });
    expect(edited).toMatchObject({ kind: "level", name: "Reviewed Ground", elevationMm: originalLevel.elevationMm });
    expect({ ...edited, name: originalLevel.name, version: prior?.version, authoredRev: prior?.authoredRev }).toEqual(prior);
    expect(await app!.db.files.of(modelId)).toEqual(files);
  } finally {
    await client.close();
  }
}, 120_000);

test("runner failure and wall-clock timeout after a staged edit persist no output", async () => {
  const capped = localScripts(new LocalScriptRunner({ repoRoot: REPO_ROOT, limits: { ...RUNNER_CONTRACT, wallMs: 3_000 } }));
  await restart(capped);
  const sam = await signUp("sam@example.com", "Sam Example");
  const modelId = await makeModel(sam, "Sample Warehouse");
  const owner = await app!.db.userByEmail("sam@example.com");
  if (!owner) throw new Error("no model owner");
  const before = await app!.models.head(modelId);
  const files = await app!.db.files.of(modelId);
  const access = await signInAssistant(sam);
  const client = await connect(access);
  let apply: Body;
  try {
    const staged = LEVEL_SCRIPT("staged-level", "Staged Level", 4100);
    const reads = { levels: true };
    const run = (source: string) => call(client, "bim_run_script", { project_id: HOSTED_PROJECT_ID, model_id: modelId, script: { source, reads } });
    const preview = await run(staged);
    expect(preview).toMatchObject({ status: "previewed", changes: { creates: 1, edits: 0, deletes: 0 } });
    apply = (preview.apply_with as { args: Body }).args;
    for (const [statement, code] of [["throw new Error('Review stopped');", "script_error"], ["for (;;) {}", "cap_time"]] as const) {
      const source = staged.replace("\n  },\n", `\n    ${statement}\n  },\n`);
      const answer = await run(source);
      expect(answer).toMatchObject({ status: "stopped", code, nothing_changed: true });
      expect(answer).not.toHaveProperty("apply_with");
      expect(answer).not.toHaveProperty("exported_files");
      expect(await app!.models.head(modelId)).toEqual(before);
      expect(await app!.db.files.of(modelId)).toEqual(files);
      expect(await app!.db.assistantApprovalsOf(owner.id)).toEqual([]);
    }
  } finally {
    await client.close();
  }

  // Interrupt only the runner at the apply boundary. The app still handles
  // the original apply arguments from the successful preview.
  await restart({ ...scripts, run: async () => ({ ok: false, code: "cap_time", message: "the runner reached its time limit", ms: 3_000 }) });
  const retry = await connect(access);
  try {
    expect(await call(retry, "bim_apply_output", apply)).toMatchObject({ status: "stopped", code: "cap_time", nothing_changed: true });
    expect(await app!.models.head(modelId)).toEqual(before);
    expect(await app!.db.files.of(modelId)).toEqual(files);
    expect(await app!.db.assistantApprovalsOf(owner.id)).toEqual([]);
  } finally {
    await retry.close();
  }
}, 120_000);
