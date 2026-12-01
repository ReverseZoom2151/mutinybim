/**
 * @jest-environment node
 *
 * The reads a script declares in its text (MutinyBench trace review, #256):
 * a built-in part type id carries a version (`builtin:plumbing-lavatory@1`),
 * so reads.partTypes takes it; and reads that are plain values but not valid
 * are named entry by entry, not reported as "couldn't be read from its text".
 *
 * Driven the way an outside agent drives it: an MCP client on the open tool
 * server, the open local host, an in-memory model server and the real local
 * script runner.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { scriptReadsSchema } from "@permitzip/bim-library";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import { declaredReadsOf, declaredReadsProblem } from "../src/scripts/tools";

const REPO_ROOT = resolve(__dirname, "../../..");

type Body = Record<string, unknown>;

const script = (reads: string, body = '    equipment.place(ctx, { level: "level-1", type: "builtin:plumbing-lavatory@1", at: { x: units.ft(5), y: units.ft(5) }, mark: "L-1" });') =>
  ['import { defineScript, equipment, units } from "@permitzip/bim-script";', "export default defineScript({", '  kind: "layout",', `  reads: ${reads},`, "  parameters: {},", "  run(ctx) {", body, "  },", "});", ""].join("\n");

function bodyOf(result: unknown): Body {
  const content = (result as { content?: { type: string; text?: string }[] }).content ?? [];
  const text = content[0]?.text ?? "";
  return text.trimStart().startsWith("{") ? (JSON.parse(text) as Body) : { message: text };
}

describe("script-reads-part-type-ids: the part type ids reads.partTypes takes", () => {
  it("takes a built-in id with its version, a firm's dotted id and a pattern", () => {
    for (const id of ["builtin:gfci-receptacle@1", "builtin:panelboard-225@1", "builtin:*@1", "acme.rtu.10t", "acme.rtu.*", "*"]) {
      expect(scriptReadsSchema.safeParse({ partTypes: [id] }).success).toBe(true);
    }
  });

  it("still refuses an id with spaces, slashes or quotes", () => {
    for (const id of ["bad id", "acme/rtu", 'a"b', "", "a".repeat(201)]) {
      expect(scriptReadsSchema.safeParse({ partTypes: [id] }).success).toBe(false);
    }
  });

  it("keeps @ out of the other reads that take a pattern", () => {
    expect(scriptReadsSchema.safeParse({ fields: ["values.flow@1"] }).success).toBe(false);
    expect(scriptReadsSchema.safeParse({ calc: ["pressure_loss@1"] }).success).toBe(false);
  });
});

describe("script-reads-part-type-ids: reads read from a script's text", () => {
  it("reads a built-in id with its version", () => {
    expect(declaredReadsOf(script('{ levels: true, partTypes: ["builtin:plumbing-lavatory@1"] }'))).toEqual({ levels: true, partTypes: ["builtin:plumbing-lavatory@1"] });
  });

  it("names the entry and its value when plain-value reads are not valid", () => {
    expect(declaredReadsProblem(script('{ partTypes: ["builtin:x@1", "bad id"] }'))).toBe(
      'The reads this script declares aren\'t valid: reads.partTypes[1] "bad id" isn\'t a part type id or pattern (letters, digits and . _ : @ -, with * for any run of characters, such as builtin:panelboard-225@1 or acme.rtu.*). Fix it in the script\'s reads.',
    );
    expect(declaredReadsProblem(script('{ levels: "yes" }'))).toMatch(/^The reads this script declares aren't valid: reads\.levels "yes": Invalid input: expected boolean/);
    expect(declaredReadsProblem(script('{ levels: true, kind: ["wall"] }'))).toMatch(/reads: .*"kind"/);
  });

  it("has no problem to name when the reads are valid, or aren't plain values", () => {
    expect(declaredReadsProblem(script("{ levels: true }"))).toBeNull();
    expect(declaredReadsProblem(script("READS"))).toBeNull();
    expect(declaredReadsProblem(script("{ ...base, levels: true }"))).toBeNull();
  });
});

describe("script-reads-part-type-ids: bim_run_script with the reads in the script's text", () => {
  let models: LocalModelServer;
  beforeAll(async () => {
    installFirstPartyAddOns();
    models = startInMemoryModelServer();
    await models.seed(starterModel("demo"));
  });
  afterAll(() => models.close());

  async function connect() {
    const host = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const client = new Client({ name: "reads-part-type-ids", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return { call: async (name: string, args: Body) => bodyOf(await client.callTool({ name, arguments: args })), close: () => client.close() };
  }

  it("runs a script whose reads name a built-in part type id with its version", async () => {
    const c = await connect();
    const ran = await c.call("bim_run_script", { model_id: "demo", script: { source: script('{ levels: true, partTypes: ["builtin:plumbing-lavatory@1"] }') } });
    expect(ran).toMatchObject({ status: "previewed" });
    await c.close();
  }, 180_000);

  it("a bad read names the entry, not a text it couldn't read", async () => {
    const c = await connect();
    const ran = await c.call("bim_run_script", { model_id: "demo", script: { source: script('{ levels: true, partTypes: ["bad id"] }') } });
    const words = JSON.stringify(ran);
    expect(words).toContain('reads.partTypes[0] \\"bad id\\" isn\'t a part type id or pattern');
    expect(words).not.toContain("couldn't be read from its text");
    await c.close();
  }, 180_000);
});
