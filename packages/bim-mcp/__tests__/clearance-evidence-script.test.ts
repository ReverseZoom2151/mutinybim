/** @jest-environment node */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { DEFAULT_SETTINGS, executeCommand, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { KIT_ENTRIES } from "@permitzip/bim-script";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer } from "@permitzip/bim-mcp/local";
import { declaredReads } from "../src/examples";

test("the documented clearance-evidence script runs on two selected records and reports without edits", async () => {
  const model_id = "duct-evidence";
  let model: ModelState = { modelId: model_id, revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const edit = (command: Command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  };
  edit({ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 3000 });
  for (const [prefix, kind, y] of [["supply", "supply_air", 0], ["return", "return_air", 220], ["other", "supply_air", 1000]] as const) {
    edit({
      type: "route_run", idPrefix: prefix, levelId: "L1", domain: "duct",
      size: { shape: "rect", width: 200, height: 600 }, elevationMm: 3000,
      system: { id: `${prefix}-system`, kind, name: prefix },
      points: [{ x: 0, y }, { x: 3000, y }],
    });
  }
  const source = KIT_ENTRIES.find((e) => e.name === "checks.clearanceEvidence")?.example;
  if (!source) throw new Error("Missing worked clearance-evidence script");
  const reads = declaredReads(source);
  expect(reads).toEqual({ levels: true, ids: ["supply-s1", "return-s1"] });

  const models = startInMemoryModelServer();
  const client = new Client({ name: "clearance-evidence", version: "1.0.0" });
  try {
    await models.seed(model);
    const host = createLocalHost({ server: models, repoRoot: resolve(__dirname, "../../.."), approve: "auto" });
    const server = createBimToolServer({ host, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(b), client.connect(a)]);
    const run = async (input: string) => {
      const script = { source: input, reads: declaredReads(input) };
      const res = await client.callTool({ name: "bim_run_script", arguments: { model_id, script } }) as { content: { text: string }[] };
      return JSON.parse(res.content[0]?.text ?? "{}") as { report?: { value: unknown }[] };
    };
    const reported = await run(source);
    expect(reported).toMatchObject({
      status: "reported", nothing_changed: true,
      report: [{ label: "Duct clearance evidence", value: {
        kind: "native-solids", basis: "straight-rectangular-lint-solids", boundsMeet: true, measurement: {
          kind: "gap", length: { kind: "length", value: 0.02 },
        },
      } }],
    });
    const missing = await run(source.replace('ids: ["supply-s1", "return-s1"]', 'ids: ["supply-s1"]'));
    expect(missing).toMatchObject({
      status: "reported", nothing_changed: true,
      report: [{ value: { kind: "unread", elementId: "return-s1", reason: "missing-element" } }],
    });
  } finally {
    await client.close();
    await models.close();
  }
}, 120_000);
