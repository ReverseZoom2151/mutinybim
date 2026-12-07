/**
 * @jest-environment node
 *
 * When the person returns a checked plan for changes, bim_apply_output saves
 * nothing and answers revision_requested with their review_feedback. The
 * result itself says what to do next (revise from the feedback, preview
 * again), so the tool description does not have to.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { LOCAL_SCHEMAS, createBimToolServer, type ApprovalDecision } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";

const REPO_ROOT = resolve(__dirname, "../../..");

const LEVEL_SCRIPT = [
  'import { defineScript } from "@permitzip/bim-script";',
  "export default defineScript({",
  '  kind: "layout",',
  "  reads: { levels: true },",
  "  parameters: {},",
  "  run(ctx) {",
  '    ctx.edit({ type: "create_level", levelId: "level-review", name: "Review level", elevationMm: 7000 });',
  "  },",
  "});",
  "",
].join("\n");

type Body = Record<string, unknown>;

describe("a plan returned for changes says what to do next", () => {
  let models: LocalModelServer;
  let decision: ApprovalDecision;

  beforeAll(() => installFirstPartyAddOns());
  beforeEach(async () => {
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
  });
  afterEach(() => models.close());

  async function connect() {
    const base = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const host = { ...base, approvals: { mode: "host_decided" as const, decide: async () => decision } };
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name: "revision-requested-test", version: "1.0.0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const call = async (name: string, args: Body): Promise<Body> => {
      const res = await client.callTool({ name, arguments: args });
      return JSON.parse((res.content as { text: string }[])[0]!.text) as Body;
    };
    return { call, listTools: () => client.listTools(), close: () => client.close() };
  }

  it("revision_requested carries the person's feedback and a plain next step, and saves nothing", async () => {
    const c = await connect();
    try {
      const head = await models.head("demo");
      const preview = await c.call("bim_run_script", { model_id: "demo", script: { source: LEVEL_SCRIPT, reads: { levels: true } } });
      expect(preview.status).toBe("previewed");
      const args = (preview.apply_with as { args: Body }).args;

      const feedback = { approval_id: "approval-1", model_id: "demo", base_revision: head!.revision, note: "Put this level at 6 m instead.", pin: { panel: 0, level: "level-1", x: 120, y: 80 } };
      decision = { approved: false, message: "Returned for changes.", reviewFeedback: feedback };
      const returned = await c.call("bim_apply_output", args);
      expect(returned).toMatchObject({ status: "revision_requested", nothing_changed: true, review_feedback: feedback });
      expect(typeof returned.next).toBe("string");
      expect(returned.next).toContain("review_feedback");
      expect(returned.next).toContain("bim_run_script");
      expect(returned.next).toContain("Nothing was saved");
      expect(await models.head("demo")).toEqual(head);

      // A plain refusal has no feedback to revise from, so it carries neither.
      decision = { approved: false, message: "Not approved." };
      const refused = await c.call("bim_apply_output", args);
      expect(refused).toMatchObject({ status: "not_approved", nothing_changed: true });
      expect(refused).not.toHaveProperty("review_feedback");
      expect(refused).not.toHaveProperty("next");
      expect(await models.head("demo")).toEqual(head);
    } finally {
      await c.close();
    }
  });

  it("bim_apply_output's description leaves the revision guidance to the result", async () => {
    const c = await connect();
    try {
      const { tools } = await c.listTools();
      const apply = tools.find((t) => t.name === "bim_apply_output");
      expect(apply?.description).toBeDefined();
      expect(apply?.description).not.toContain("revision_requested");
    } finally {
      await c.close();
    }
  });
});
