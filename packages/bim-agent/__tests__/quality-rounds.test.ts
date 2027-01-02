/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Quality rounds (quality.ts): after the edits land, the loop runs the model checks read-only and gives what they find
// back for at most `rounds` fix rounds. Recorded LLM replies drive the real core tools on an in-memory model server;
// a fake checker says what the checks find, so each test sets the counts. One test runs the default checker on the
// real tools. Nothing calls a network.

import path from "node:path";
import { startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import {
  agentAiClient, askPerson, coreToolsChecker, formatAgentRecord, parseAgentRecord, qualityCheckScript, runAgent, startLocalAgent,
  type AgentQualityOptions, type AgentTools, type LocalAgent, type QualityCheckInput, type QualityFinding,
} from "../src";
import { addLevelTurns, RECORDED_ENDPOINT, recordedReplies, resolveSecret, ROUTES, type Turn } from "./recorded";

jest.setTimeout(300_000);

const REPO = path.resolve(__dirname, "../../..");
let server: LocalModelServer;
let agent: LocalAgent;
let calls: string[];
let tools: AgentTools;
// A fresh model for each test, on one server and one agent (starting the script runner is the slow part).
let MODEL = "";
let models = 0;

beforeAll(async () => {
  server = startInMemoryModelServer();
  agent = await startLocalAgent({ server, repoRoot: REPO, approval: () => askPerson(async () => "yes"), runId: "run-quality", agentName: "test agent" });
  tools = {
    ...agent.tools,
    async call(name, args, meta, signal) {
      calls.push(name);
      return agent.tools.call(name, args, meta, signal);
    },
  };
});

beforeEach(async () => {
  MODEL = `quality-test-${++models}`;
  await server.seed(starterModel(MODEL));
  calls = [];
});

afterAll(async () => {
  await agent?.close();
  await server?.close();
});

const levelScript = (name: string, m: number) => `import { defineScript, units, building } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Add ${name}");
    building.level(ctx, { name: "${name}", elevation: units.m(${m}) });
  },
});
`;

/** One fix round: check, preview and apply a new script, then the summary. */
function fixTurns(name: string, m: number, summary: string): Turn[] {
  const source = levelScript(name, m);
  return [
    { tool: "bim_check_output", args: { script: { source } } },
    { tool: "bim_run_script", args: { model_id: MODEL, script: { source } } },
    { tool: "bim_apply_output", args: (ctx) => ((ctx.lastToolAnswer()?.apply_with as { args?: Record<string, unknown> } | undefined)?.args ?? { model_id: MODEL }) },
    { text: summary },
  ];
}

const finding = (rule: string, severity: "error" | "warning" = "error"): QualityFinding => ({
  rule, severity, message: `${rule} on the new level`, elementIds: ["lvl-x"], hint: "Move it with building.moveWall.",
});

/** A checker that answers each check with the next list, and keeps what it was asked. */
function fakeChecker(...answers: (readonly QualityFinding[] | Error)[]) {
  const asked: QualityCheckInput[] = [];
  return {
    asked,
    checker: async (input: QualityCheckInput) => {
      asked.push(input);
      const next = answers.shift();
      if (!next) throw new Error("the fake checker has no more answers");
      if (next instanceof Error) throw next;
      return { findings: next };
    },
  };
}

async function run(turns: readonly Turn[], quality?: AgentQualityOptions, extra: { maxSteps?: number; record?: true } = {}) {
  const replies = recordedReplies(turns);
  const ai = agentAiClient({ endpoints: [RECORDED_ENDPOINT], router: { routes: ROUTES }, fetch: replies.fetch, resolveSecret }, agent.state);
  const events: string[] = [];
  const result = await runAgent({
    task: "Add a level called Level 2 at 3.5 m.", modelId: MODEL, ai, tools, state: agent.state,
    ...(quality ? { quality } : {}), ...extra, onEvent: (e) => { if (e.type === "quality") events.push(e.line); },
  });
  return { result, replies, events };
}

/** The text of the last user message in a request. */
function lastUserText(body: Record<string, unknown>): string {
  const user = [...(body.messages as { role: string; content: unknown }[])].reverse().find((m) => m.role === "user");
  return typeof user?.content === "string" ? user.content : JSON.stringify(user?.content);
}

describe("quality rounds", () => {
  it("are off by default: no check, no extra call, nothing added to the result", async () => {
    const turns = addLevelTurns(MODEL);
    const { result, replies } = await run(turns);
    expect(result).toMatchObject({ status: "done", reason: "finished" });
    expect(result.applies).toEqual([expect.objectContaining({ landed: true })]);
    expect(result).not.toHaveProperty("quality");
    expect(replies.sent).toHaveLength(turns.length);
    // The run's own calls and the read-back, and nothing a check would send.
    expect(calls).toEqual(["bim_script_reference", "bim_check_output", "bim_run_script", "bim_apply_output", "bim_query_elements"]);

    const zero = fakeChecker([finding("clash-hard")]);
    const off = await run(addLevelTurns(MODEL), { rounds: 0, checker: zero.checker });
    expect(off.result).not.toHaveProperty("quality");
    expect(zero.asked).toHaveLength(0);
  });

  it("stops on zero findings without another AI call, and says so after the summary", async () => {
    const fake = fakeChecker([]);
    const turns = addLevelTurns(MODEL);
    const { result, replies, events } = await run(turns, { rounds: 3, checker: fake.checker });
    expect(replies.sent).toHaveLength(turns.length);
    expect(fake.asked).toHaveLength(1);
    expect(fake.asked[0]).toMatchObject({ modelId: MODEL, round: 0, projectId: "local", branch: "main" });
    expect(fake.asked[0]!.changedIds.length).toBeGreaterThan(0);
    expect(result.quality).toEqual({
      maxRounds: 3, fixRounds: 0, stop: "clean",
      rounds: [{ round: 0, step: turns.length, status: "checked", errors: 0, warnings: 0, total: 0, byRule: {}, truncated: false, then: "clean" }],
    });
    expect(result.message).toMatch(/^Added Level 2 at 3\.5 m\.\n\nModel checks after the edits, findings by round: 0 \(0 fix rounds; stopped: no findings left\)\./);
    expect(events).toEqual(["model checks, round 0: 0 findings (0 errors)"]);
  });

  it("gives the findings back; the fix is checked, previewed and approved; the next check counts what is left", async () => {
    const fake = fakeChecker([finding("clash-hard"), finding("duplicate-footprint", "warning")], []);
    const turns = [...addLevelTurns(MODEL, "Added Level 2."), ...fixTurns("Level 3", 7, "Added Level 2 and fixed the clash.")];
    const { result, replies, events } = await run(turns, { rounds: 2, checker: fake.checker }, { record: true });

    expect(result).toMatchObject({ status: "done", reason: "finished" });
    expect(replies.sent).toHaveLength(turns.length);
    // Both edits went through preview and the person's approval.
    expect(result.applies).toEqual([
      expect.objectContaining({ landed: true, approvedBy: "ask:person" }),
      expect.objectContaining({ landed: true, approvedBy: "ask:person" }),
    ]);
    expect(result.toolCalls.map((c) => c.name)).toEqual([
      "bim_script_reference", "bim_check_output", "bim_run_script", "bim_apply_output", "bim_check_output", "bim_run_script", "bim_apply_output"]);

    // The findings went back in the request after the first summary, as data inside marks, with the trusted note outside.
    const asked = lastUserText(replies.sent[6]!.body);
    expect(asked).toMatch(/^MutinyBIM's model checks found 2 problems \(1 error, 1 warning\) on the elements this run changed\. This is fix round 1 of at most 2\./);
    expect(asked).toContain("each apply is approved as usual");
    expect(asked).toContain('<tool-data tool="model-checks">');
    const data = /<tool-data tool="model-checks">\n([\s\S]*)\n<\/tool-data>/.exec(asked)?.[1];
    expect(JSON.parse(data!)).toEqual([
      { rule: "clash-hard", severity: "error", message: "clash-hard on the new level", elementIds: ["lvl-x"], hint: "Move it with building.moveWall." },
      { rule: "duplicate-footprint", severity: "warning", message: "duplicate-footprint on the new level", elementIds: ["lvl-x"], hint: "Move it with building.moveWall." },
    ]);

    // The second check sees the ids of both saves.
    expect(fake.asked.map((a) => a.round)).toEqual([0, 1]);
    expect(fake.asked[1]!.changedIds.length).toBeGreaterThan(fake.asked[0]!.changedIds.length);
    expect(result.quality).toMatchObject({ maxRounds: 2, fixRounds: 1, stop: "clean" });
    expect(result.quality!.rounds).toEqual([
      expect.objectContaining({ round: 0, errors: 1, warnings: 1, total: 2, byRule: { "clash-hard": 1, "duplicate-footprint": 1 }, then: "fix" }),
      expect.objectContaining({ round: 1, errors: 0, warnings: 0, total: 0, byRule: {}, then: "clean" }),
    ]);
    expect(events).toEqual(["model checks, round 0: 2 findings (1 error), asking for a fix", "model checks, round 1: 0 findings (0 errors)"]);
    expect(result.message).toContain("Model checks after the edits, findings by round: 2 → 0 (1 fix round; stopped: no findings left).");

    // The run record keeps each round's counts, in order with the applies, and reads back.
    const record = result.record!;
    const quality = record.entries.filter((e) => e.type === "quality");
    expect(quality).toEqual([
      expect.objectContaining({ type: "quality", round: 0, total: 2, errors: 1, warnings: 1, byRule: { "clash-hard": 1, "duplicate-footprint": 1 }, then: "fix" }),
      expect.objectContaining({ type: "quality", round: 1, total: 0, then: "clean" }),
    ]);
    const types = record.entries.map((e) => e.type === "call" ? e.tool : e.type);
    expect(types.indexOf("quality")).toBeGreaterThan(types.indexOf("apply"));
    expect(types.lastIndexOf("quality")).toBeGreaterThan(types.lastIndexOf("apply"));
    const parsed = parseAgentRecord(JSON.stringify(record));
    expect(parsed.ok).toBe(true);
    const shown = formatAgentRecord(record);
    expect(shown).toContain("model checks, round 0: 2 findings (1 error, 1 warning) · clash-hard 1, duplicate-footprint 1 · then fix");
    expect(shown).toContain("model checks, round 1: 0 findings (0 errors, 0 warnings) · then clean");
  });

  it("gives at most `rounds` fix rounds, then reports what is left", async () => {
    const fake = fakeChecker([finding("a"), finding("b"), finding("c")], [finding("a"), finding("b")]);
    const turns = [...addLevelTurns(MODEL, "Added Level 2."), ...fixTurns("Level 3", 7, "Fixed one.")];
    const { result, replies } = await run(turns, { rounds: 1, checker: fake.checker });
    expect(result).toMatchObject({ status: "done", reason: "finished" });
    expect(replies.sent).toHaveLength(turns.length);
    expect(fake.asked).toHaveLength(2);
    expect(result.quality).toMatchObject({ fixRounds: 1, stop: "rounds" });
    expect(result.quality!.rounds.map((r) => [r.total, r.then])).toEqual([[3, "fix"], [2, "rounds"]]);
    expect(result.message).toContain("Model checks after the edits, findings by round: 3 → 2 (1 fix round; stopped: the fix rounds were used up).");
  });

  it("stops when a fix round does not lower the count", async () => {
    const fake = fakeChecker([finding("a"), finding("b")], [finding("a"), finding("c")]);
    const turns = [...addLevelTurns(MODEL, "Added Level 2."), ...fixTurns("Level 3", 7, "Tried a fix.")];
    const { result, replies } = await run(turns, { rounds: 3, checker: fake.checker });
    expect(replies.sent).toHaveLength(turns.length);
    expect(result.quality).toMatchObject({ fixRounds: 1, stop: "no_progress" });
    expect(result.quality!.rounds.map((r) => [r.total, r.then])).toEqual([[2, "fix"], [2, "no_progress"]]);
  });

  it("stops without another check when a fix round saves nothing", async () => {
    const fake = fakeChecker([finding("a")]);
    const turns = [...addLevelTurns(MODEL, "Added Level 2."), { text: "The finding is intended: the level is a reference." }];
    const { result, replies } = await run(turns, { rounds: 3, checker: fake.checker });
    expect(result).toMatchObject({ status: "done", message: expect.stringMatching(/^The finding is intended/) });
    expect(replies.sent).toHaveLength(turns.length);
    expect(fake.asked).toHaveLength(1);
    expect(result.quality).toMatchObject({ fixRounds: 1, stop: "no_progress" });
    expect(result.quality!.rounds).toHaveLength(1);
  });

  it("stops the rounds on a failed check, and the run still finishes", async () => {
    const fake = fakeChecker(new Error("runner down"));
    const turns = addLevelTurns(MODEL);
    const { result, replies } = await run(turns, { rounds: 2, checker: fake.checker });
    expect(result).toMatchObject({ status: "done", reason: "finished" });
    expect(replies.sent).toHaveLength(turns.length);
    expect(result.quality).toMatchObject({ fixRounds: 0, stop: "check_failed", rounds: [expect.objectContaining({ status: "failed", then: "check_failed" })] });
    expect(result.message).toContain("Model checks after the edits, findings by round: check failed (0 fix rounds; stopped: the check failed).");
  });

  it("gives no fix round when no AI call is left", async () => {
    const fake = fakeChecker([finding("a")]);
    const turns = addLevelTurns(MODEL);
    const { result, replies } = await run(turns, { rounds: 2, checker: fake.checker }, { maxSteps: turns.length });
    expect(replies.sent).toHaveLength(turns.length);
    expect(result).toMatchObject({ status: "done", reason: "finished" });
    expect(result.quality).toMatchObject({ fixRounds: 0, stop: "steps" });
  });

  it("checks nothing when no edit landed", async () => {
    const fake = fakeChecker([finding("a")]);
    const { result } = await run([{ text: "Plan." }, { text: "Nothing to change." }], { rounds: 2, checker: fake.checker });
    expect(fake.asked).toHaveLength(0);
    expect(result.quality).toEqual({ maxRounds: 2, rounds: [], fixRounds: 0, stop: null });
    expect(result.message).toBe("Nothing to change.");
  });

  it("refuses rounds that are not a whole number", async () => {
    const { result } = await run([], { rounds: -1 });
    expect(result).toMatchObject({ status: "failed", reason: "error", message: expect.stringContaining("quality.rounds must be a non-negative whole number.") });
    const shown = await run([], { rounds: 1, maxFindings: 0 });
    expect(shown.result.message).toContain("quality.maxFindings must be a positive whole number.");
  });

  it("shows the LLM at most maxFindings, errors first, and still counts every one", async () => {
    const many = [finding("w1", "warning"), finding("w2", "warning"), finding("e1"), finding("w3", "warning")];
    const fake = fakeChecker(many, []);
    const turns = [...addLevelTurns(MODEL, "Added Level 2."), ...fixTurns("Level 3", 7, "Fixed.")];
    const { result, replies } = await run(turns, { rounds: 1, checker: fake.checker, maxFindings: 2 });
    const asked = lastUserText(replies.sent[6]!.body);
    expect(asked).toContain("found 4 problems (1 error, 3 warnings)");
    expect(asked).toContain("The list shows 2; fix those first.");
    const data = /<tool-data tool="model-checks">\n([\s\S]*)\n<\/tool-data>/.exec(asked)?.[1];
    expect((JSON.parse(data!) as { rule: string }[]).map((f) => f.rule)).toEqual(["e1", "w1"]);
    expect(result.quality!.rounds[0]).toMatchObject({ total: 4, errors: 1, warnings: 3 });
  });
});

describe("the default checker", () => {
  it("runs a read-only check script and the validation issues through the core tools", async () => {
    const turns = addLevelTurns(MODEL);
    const { result } = await run(turns, { rounds: 1 });
    expect(result).toMatchObject({ status: "done", reason: "finished" });
    // The check is two reads after the save, before the read-back; no apply follows them.
    const after = calls.slice(calls.indexOf("bim_apply_output") + 1);
    expect(after).toEqual(["bim_run_script", "bim_validation_issues", "bim_query_elements"]);
    expect(result.quality).toMatchObject({ stop: "clean", rounds: [expect.objectContaining({ status: "checked", total: 0 })] });
    expect(result.applies).toHaveLength(1);
  });

  it("finds a real problem on the changed elements and names its rule", async () => {
    // Two walls drawn on top of each other: the model checks flag the pair.
    const walls = `import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall"] },
  parameters: {},
  run(ctx) {
    ctx.label("Two walls on one line");
    const level = building.level(ctx, { id: "q-level", name: "Quality level", elevation: units.m(20) });
    for (const id of ["q-wall-a", "q-wall-b"]) {
      building.wall(ctx, { id, level, from: { x: units.m(0), y: units.m(0) }, to: { x: units.m(6), y: units.m(0) }, thickness: units.mm(200), height: units.m(3) });
    }
  },
});
`;
    const ran = await agent.tools.call("bim_run_script", { model_id: MODEL, script: { source: walls } });
    const args = (ran.body.apply_with as { args: Record<string, unknown> }).args;
    const applied = await agent.tools.call("bim_apply_output", args);
    expect(applied.body.status).toBe("saved");
    const changed = (applied.body.changedIds as string[]);
    const wallIds = changed.filter((id) => id.startsWith("q-wall-"));
    expect(wallIds).toHaveLength(2);

    const check = coreToolsChecker(agent.tools);
    const found = await check({ modelId: MODEL, round: 0, changedIds: changed, projectId: null, branch: null });
    expect(found.findings.length).toBeGreaterThan(0);
    expect(found.findings.every((f) => f.elementIds.some((id) => changed.includes(id)))).toBe(true);
    expect(found.findings.map((f) => f.rule)).toEqual(expect.arrayContaining([expect.stringMatching(/clash|duplicate/)]));

    // Elements the run did not change are left out.
    const level = changed.filter((id) => !wallIds.includes(id));
    const elsewhere = await check({ modelId: MODEL, round: 0, changedIds: level, projectId: null, branch: null });
    expect(elsewhere.findings.filter((f) => f.elementIds.some((id) => wallIds.includes(id)))).toEqual([]);
  });

  it("stops the rounds when the check script does not report", async () => {
    const broken: AgentTools = { ...agent.tools, async call(name, args, meta, signal) {
      if (name === "bim_run_script") return { body: { status: "stopped", message: "runner down" }, text: "", isError: true };
      return agent.tools.call(name, args, meta, signal);
    } };
    await expect(coreToolsChecker(broken)({ modelId: MODEL, round: 0, changedIds: [], projectId: null, branch: null })).rejects.toThrow(/did not report \(runner down\)/);
  });

  it("writes the changed ids into the script as JSON, capped", () => {
    const source = qualityCheckScript(['a"b', "c"]);
    expect(source).toContain('const IDS: readonly string[] = ["a\\"b","c"];');
    expect(source).toContain('kind: "report"');
    expect(qualityCheckScript(Array.from({ length: 600 }, (_, i) => `id-${i}`))).toContain('"id-499"]');
  });
});
