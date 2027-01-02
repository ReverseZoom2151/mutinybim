/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Text mode end to end: a model whose profile says it cannot call tools. Recorded text replies (through the real
// bim-ai client) drive the real core tools in process, on an in-memory model server, with the local script runner.
// The harness looks the reference up itself, takes one script block from each reply, checks and previews it, repairs
// on failure a bounded number of times, and asks the host's approval before anything is saved.

import path from "node:path";
import { findProfile, textOnlyProfile, type AiClientOptions } from "@permitzip/bim-ai";
import { startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import {
  agentAiClient, agentMode, askPerson, DECLINED, runAgent, scriptBlockOf, startLocalAgent, type AgentApproval, type AgentOptions, type LocalAgent,
} from "../src";
import { LEVEL_SCRIPT, RECORDED_ENDPOINT, recordedReplies, resolveSecret, ROUTES, type SentCall } from "./recorded";

jest.setTimeout(180_000);

const REPO = path.resolve(__dirname, "../../..");
const MODEL = "agent-text-test";
const TASK = "Add a level called Level 2 at 3.5 m.";
const TEXT_ONLY = textOnlyProfile(findProfile(RECORDED_ENDPOINT.stack, "recorded-model"), "assumed: a test model served without tool calling");

const fenced = (source: string, label = "ts") => `Here is the script.\n\n\`\`\`${label}\n${source}\`\`\`\n`;

/** Fails the check: a syntax error. */
const BROKEN_SCRIPT = LEVEL_SCRIPT.replace("units.m(3.5) });", "units.m(3.5) );");
/** Passes the check and fails the preview: no such kit function. */
const MISSPELT_SCRIPT = LEVEL_SCRIPT.replace("building.level(", "building.levle(");

const REPORT_SCRIPT = `import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    ctx.label("Count the levels");
    ctx.report("levels", { count: ctx.model.levels().length });
  },
});
`;

interface Setup { readonly server: LocalModelServer; readonly agent: LocalAgent }

async function setup(approval: () => AgentApproval): Promise<Setup> {
  const server = startInMemoryModelServer();
  await server.seed(starterModel(MODEL));
  const agent = await startLocalAgent({ server, repoRoot: REPO, approval, runId: "run-text-1", agentName: "text agent" });
  return { server, agent };
}

async function levels(server: LocalModelServer): Promise<string[]> {
  const head = await server.head(MODEL);
  return Object.values(head?.elements ?? {}).flatMap((e) => (e.kind === "level" ? [e.name] : [])).sort();
}

function client(s: Setup, texts: readonly string[], profiles: AiClientOptions["profiles"] = [TEXT_ONLY]) {
  const replies = recordedReplies(texts.map((text) => ({ text })));
  const ai = agentAiClient({ endpoints: [RECORDED_ENDPOINT], router: { routes: ROUTES }, fetch: replies.fetch, resolveSecret, profiles }, s.agent.state);
  return { ai, replies };
}

async function run(s: Setup, texts: readonly string[], extra: Partial<AgentOptions> = {}, exampleHit?: string) {
  const { ai, replies } = client(s, texts);
  const lines: string[] = [];
  const calls: string[] = [];
  const args: Record<string, unknown>[] = [];
  const tools = { ...s.agent.tools, call: async (...a: Parameters<LocalAgent["tools"]["call"]>) => {
    calls.push(a[0]);
    args.push(a[1]);
    const answer = await s.agent.tools.call(...a);
    // The search ranks kit functions first; a test that needs an example hit adds one, as a search for it would list it.
    if (!exampleHit || a[0] !== "bim_script_reference" || typeof a[1].search !== "string" || !Array.isArray(answer.body.hits)) return answer;
    const body = { ...answer.body, hits: [{ kind: "example", name: exampleHit, summary: "An example." }, ...answer.body.hits] };
    return { ...answer, body, text: JSON.stringify(body) };
  } };
  const result = await runAgent({ task: TASK, modelId: MODEL, ai, tools, state: s.agent.state, onEvent: (e) => lines.push(e.line), ...extra });
  return { result, sent: replies.sent, lines, calls, args };
}

const userTexts = (call: SentCall) => ((call.body.messages ?? []) as { role?: string; content?: unknown }[])
  .filter((m) => m.role === "user").map((m) => String(m.content));

describe("scriptBlockOf", () => {
  it("takes the one script block and refuses none, several, unclosed or empty by name", () => {
    expect(scriptBlockOf(fenced("const a = 1;\n"))).toEqual({ source: "const a = 1;\n" });
    expect(scriptBlockOf("```typescript\nconst a = 1;\n```")).toEqual({ source: "const a = 1;\n" });
    expect(scriptBlockOf("~~~\nconst a = 1;\n~~~")).toEqual({ source: "const a = 1;\n" });
    // A block in another language is not a script, so it neither counts nor is taken.
    expect(scriptBlockOf(`\`\`\`json\n{"a":1}\n\`\`\`\n${fenced("const a = 1;\n")}`)).toEqual({ source: "const a = 1;\n" });
    // A longer fence holds a shorter one.
    expect(scriptBlockOf("````ts\nconst s = `\n```\n`;\n````")).toEqual({ source: "const s = `\n```\n`;\n" });
    expect(scriptBlockOf("I would use building.level.")).toEqual({ refused: "no_script_block", count: 0 });
    expect(scriptBlockOf("```python\nprint(1)\n```")).toEqual({ refused: "no_script_block", count: 0 });
    expect(scriptBlockOf(`${fenced("const a = 1;\n")}${fenced("const b = 2;\n")}`)).toEqual({ refused: "several_script_blocks", count: 2 });
    expect(scriptBlockOf("```ts\nconst a = 1;\n")).toEqual({ refused: "unclosed_script_block", count: 1 });
    expect(scriptBlockOf("```ts\n\n```")).toEqual({ refused: "empty_script_block", count: 1 });
  });
});

describe("agentMode", () => {
  it("picks text mode only when a routed profile cannot call tools, unless the mode is named", async () => {
    const s = await setup(() => askPerson());
    try {
      expect(agentMode({ ai: client(s, []).ai })).toBe("text");
      expect(agentMode({ ai: client(s, [], []).ai })).toBe("tools");
      expect(agentMode({ ai: client(s, []).ai, mode: "tools" })).toBe("tools");
      expect(agentMode({ ai: client(s, [], []).ai, mode: "text" })).toBe("text");
    } finally {
      await s.agent.close();
    }
  });
});

describe("text mode", () => {
  it("looks the reference up itself, checks and previews the one script, and saves it only after approval", async () => {
    const questions: string[] = [];
    const s = await setup(() => askPerson(async (q) => { questions.push(q); return "yes"; }));
    try {
      const { result, sent, calls, args } = await run(s, [fenced(LEVEL_SCRIPT), "Added Level 2 at 3.5 m."], {}, "change-level");
      expect(result.status).toBe("done");
      // The apply goes out once, and the read-back after it is the loop's usual one.
      expect(calls).toEqual(["bim_script_reference", "bim_script_reference", "bim_check_output", "bim_run_script", "bim_apply_output", "bim_query_elements"]);
      expect(args.slice(0, 2)).toEqual([{ search: TASK }, { example: "change-level" }]);
      // No request ever defines tools, and the first carries the lookups the harness did.
      expect(sent).toHaveLength(2);
      for (const call of sent) expect(call.body.tools).toBeUndefined();
      const first = userTexts(sent[0]!)[0]!;
      expect(first).toContain(`Task: ${TASK}`);
      expect(first).toContain('<tool-data tool="bim_script_reference">');
      expect(first).toContain("The closest example script:");
      expect(first).toContain("defineScript(");
      expect(String((sent[0]!.body.messages as { content: string }[])[0]!.content)).toContain("You cannot call tools in this conversation.");
      expect(questions).toHaveLength(1);
      expect(result.applies).toHaveLength(1);
      expect(result.applies[0]).toMatchObject({ status: "saved", landed: true });
      expect(result.applies[0]!.approvedBy).toBe("ask:person");
      expect(result.outcome.readBack).toMatchObject({ status: "confirmed" });
      expect(result.message.startsWith("Added Level 2 at 3.5 m.")).toBe(true);
      expect(await levels(s.server)).toContain("Level 2");
    } finally {
      await s.agent.close();
    }
  });

  it("sends a failed check back for a repair turn, and previews only the fixed script", async () => {
    const s = await setup(() => askPerson(async () => "yes"));
    try {
      const { result, sent, calls, lines } = await run(s, [fenced(BROKEN_SCRIPT), fenced(LEVEL_SCRIPT), "Added Level 2 at 3.5 m."]);
      expect(result.status).toBe("done");
      expect(calls.filter((c) => c === "bim_check_output")).toHaveLength(2);
      expect(calls.filter((c) => c === "bim_run_script")).toHaveLength(1);
      expect(lines).toContain("repair 1 of 3: the check failed");
      const repair = userTexts(sent[1]!).at(-1)!;
      expect(repair).toContain("The check found problems in your script.");
      expect(repair).toContain('<tool-data tool="bim_check_output">');
      // Only the latest attempt goes back: the task, the broken reply, the findings.
      expect((sent[1]!.body.messages as unknown[]).length).toBe(4);
      expect(result.applies[0]).toMatchObject({ landed: true });
    } finally {
      await s.agent.close();
    }
  });

  it("sends a failed preview back for a repair turn", async () => {
    const s = await setup(() => askPerson(async () => "yes"));
    try {
      const { result, sent, calls, lines } = await run(s, [fenced(MISSPELT_SCRIPT), fenced(LEVEL_SCRIPT), "Added Level 2 at 3.5 m."]);
      expect(lines).toContain("repair 1 of 3: the preview failed");
      expect(userTexts(sent[1]!).at(-1)).toContain("The preview did not succeed.");
      expect(calls.filter((c) => c === "bim_run_script")).toHaveLength(2);
      expect(calls.filter((c) => c === "bim_apply_output")).toHaveLength(1);
      expect(result.applies[0]).toMatchObject({ landed: true });
    } finally {
      await s.agent.close();
    }
  });

  it("refuses a reply with no script block, or with two, by name, and goes on when a repair turn is left", async () => {
    const s = await setup(() => askPerson(async () => "yes"));
    try {
      const { result, sent, calls, lines } = await run(s, [
        "I would add the level with building.level.",
        `${fenced(LEVEL_SCRIPT)}\nOr this one:\n${fenced(LEVEL_SCRIPT)}`,
        fenced(LEVEL_SCRIPT), "Added Level 2 at 3.5 m.",
      ]);
      expect(lines).toContain("script: refused, no script block");
      expect(lines).toContain("script: refused, several script blocks");
      expect(userTexts(sent[1]!).at(-1)).toMatch(/^Your reply had no script block/);
      expect(userTexts(sent[2]!).at(-1)).toMatch(/^Your reply had 2 script blocks/);
      expect(calls.filter((c) => c === "bim_check_output")).toHaveLength(1);
      expect(result.status).toBe("done");
      expect(result.applies[0]).toMatchObject({ landed: true });
    } finally {
      await s.agent.close();
    }
  });

  it("stops when the repair turns run out, and never sends an apply", async () => {
    const s = await setup(() => askPerson(async () => "yes"));
    try {
      const { result, calls } = await run(s, [fenced(BROKEN_SCRIPT), fenced(BROKEN_SCRIPT)], { maxRepairs: 1 });
      expect(result).toMatchObject({ status: "stopped", reason: "problem", applies: [] });
      expect(result.message).toContain("no repair turn was left (1 allowed)");
      expect(result.message).toContain("nothing was saved");
      expect(calls).not.toContain("bim_apply_output");
      expect(calls).not.toContain("bim_run_script");
      expect(await levels(s.server)).not.toContain("Level 2");
    } finally {
      await s.agent.close();
    }
  });

  it("saves nothing the person declines, and a summary that claims a save is replaced by the records", async () => {
    const s = await setup(() => askPerson(async () => "no"));
    try {
      const { result } = await run(s, [fenced(LEVEL_SCRIPT), "Added Level 2 at 3.5 m."]);
      expect(result.status).toBe("done");
      expect(result.applies).toEqual([expect.objectContaining({ status: "not_approved", landed: false })]);
      expect(result.message).not.toContain("Added Level 2");
      expect(result.message).toContain(DECLINED);
      expect(await levels(s.server)).not.toContain("Level 2");
    } finally {
      await s.agent.close();
    }
  });

  it("answers a question with a report-only script and sends no apply", async () => {
    const questions: string[] = [];
    const s = await setup(() => askPerson(async (q) => { questions.push(q); return "yes"; }));
    try {
      const { result, sent, calls } = await run(s, [fenced(REPORT_SCRIPT), "The model has 1 level."]);
      expect(result.status).toBe("done");
      expect(calls).not.toContain("bim_apply_output");
      expect(questions).toEqual([]);
      expect(userTexts(sent[1]!).at(-1)).toContain('<tool-data tool="bim_run_script">');
      expect(result.message).toBe("The model has 1 level.");
    } finally {
      await s.agent.close();
    }
  });

  it("refuses a repair limit out of range before any call", async () => {
    const s = await setup(() => askPerson());
    try {
      const { result, sent } = await run(s, [], { maxRepairs: 9 });
      expect(result).toMatchObject({ status: "failed", reason: "error" });
      expect(sent).toEqual([]);
    } finally {
      await s.agent.close();
    }
  });
});
