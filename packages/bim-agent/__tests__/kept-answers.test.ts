/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Clipped tool answers are kept for the run: the LLM reads the hidden part with a `read` reply, answered by the loop
// from memory, instead of running the tool again. Recorded LLM replies drive the real bim-ai client.

import path from "node:path";
import { startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { LlmMessage } from "@permitzip/bim-ai";
import {
  agentAiClient, askPerson, KeptAnswers, mayBeReadRequest, readGate, readKept, READS_USED_UP, readRequestsIn, runAgent, shortenToolResults, startLocalAgent, type AgentTools, type LocalAgent,
} from "../src";
import { RECORDED_ENDPOINT, recordedReplies, resolveSecret, ROUTES, type Turn } from "./recorded";

jest.setTimeout(120_000);

const REPO = path.resolve(__dirname, "../../..");
const MODEL = "kept-test";

/** A 30,000-character answer with a marker only past the first 12,000 characters. */
const BIG = `${"a".repeat(20_000)}HIDDEN-MARKER${"b".repeat(30_000 - 20_000 - 13)}`;

let server: LocalModelServer;
let agent: LocalAgent;

beforeEach(async () => {
  server = startInMemoryModelServer();
  await server.seed(starterModel(MODEL));
  agent = await startLocalAgent({ server, repoRoot: REPO, approval: () => askPerson(), runId: "run-kept" });
});

afterEach(async () => {
  await agent.close();
  await server.close();
});

async function run(turns: readonly Turn[], keepBytes?: number, maxReads?: number) {
  const replies = recordedReplies(turns);
  const ai = agentAiClient({ endpoints: [RECORDED_ENDPOINT], router: { routes: ROUTES }, fetch: replies.fetch, resolveSecret }, agent.state);
  const called: string[] = [];
  const tools: AgentTools = { ...agent.tools, call: async (name) => { called.push(name); return { text: BIG, body: {}, isError: false }; } };
  const lines: string[] = [];
  const shown: string[] = [];
  const result = await runAgent({
    task: "Find the marker.", modelId: MODEL, ai, tools, state: agent.state, plan: false, onEvent: (e) => lines.push(`${e.type}: ${e.line}`),
    onText: (delta) => shown.push(delta),
    ...(keepBytes !== undefined ? { keepBytes } : {}), ...(maxReads !== undefined ? { maxReads } : {}),
  });
  const lastSent = (n: number) => {
    const messages = (replies.sent[n]?.body.messages ?? []) as { role: string; content: unknown }[];
    return messages.at(-1);
  };
  return { result, replies, called, lines, lastSent, shown: shown.join("") };
}

describe("kept tool answers", () => {
  it("reads the hidden part of a clipped answer from memory, without running the tool again", async () => {
    const { result, replies, called, lines, lastSent, shown } = await run([
      { tool: "bim_script_reference", args: { search: "marker" } },
      { text: "read r1 12000" },
      { text: "Found HIDDEN-MARKER at 20000." },
    ]);

    expect(result).toMatchObject({ status: "done", message: "Found HIDDEN-MARKER at 20000." });
    expect(called).toEqual(["bim_script_reference"]);
    expect(result.toolCalls).toHaveLength(1);

    // The system prompt says how to read; the clip note names the kept answer and where to read on.
    expect(String((replies.sent[0]?.body.messages as { role: string; content: string }[])[0]?.content)).toContain("read r3 12000");
    const clipped = lastSent(1);
    expect(clipped?.role).toBe("tool");
    expect(String(clipped?.content)).not.toContain("HIDDEN-MARKER");
    expect(String(clipped?.content)).toContain("[... 18000 more characters cut; the full answer is kept as r1: to read on, reply with only: read r1 12000]");

    // The read is answered by the loop as the next user turn, with the hidden text.
    const read = lastSent(2);
    expect(read?.role).toBe("user");
    expect(String(read?.content)).toContain("[r1, characters 12000 to 24000 of 30000]");
    expect(String(read?.content)).toContain("HIDDEN-MARKER");
    expect(String(read?.content)).toContain("[6000 more characters; to read on, reply with only: read r1 24000]");
    expect(lines).toContain("read: reading more of r1");

    // The person sees the summary, never the read request.
    expect(shown).toBe("Found HIDDEN-MARKER at 20000.");
    expect(lines.filter((l) => l.startsWith("text:"))).toEqual(["text: Found HIDDEN-MARKER at 20000."]);
  });

  it("says when the full text was not kept, and answers a read of it in words", async () => {
    const { result, called, lastSent } = await run([
      { tool: "bim_script_reference", args: { search: "marker" } },
      { text: "read r1 12000" },
      { text: "Could not read it." },
    ], 1_000);

    expect(result).toMatchObject({ status: "done", message: "Could not read it." });
    expect(called).toEqual(["bim_script_reference"]);
    expect(String(lastSent(1)?.content)).toContain("the full answer was not kept (too large for this run's memory), so ask the tool for less");
    expect(String(lastSent(2)?.content)).toContain("r1 is not kept");
  });

  it("caps reads per run, and the capped turn still counts as a step", async () => {
    const { result, called, lines, lastSent } = await run([
      { tool: "bim_script_reference", args: { search: "marker" } },
      { text: "read r1 12000\nread r1 24000" },
      { text: "read r1 0" },
      { text: "Stopped reading." },
    ], undefined, 2);

    expect(result).toMatchObject({ status: "done", message: "Stopped reading.", steps: 4 });
    expect(called).toEqual(["bim_script_reference"]);
    expect(lines.filter((l) => l.startsWith("read:"))).toHaveLength(2);
    expect(String(lastSent(2)?.content)).toContain("HIDDEN-MARKER");
    expect(String(lastSent(3)?.content)).toBe(READS_USED_UP(2));
  });

  it("treats a summary that mentions a read as the summary", async () => {
    const { result } = await run([
      { tool: "bim_script_reference", args: { search: "marker" } },
      { text: "Done. I did not need to read r1 12000." },
    ]);
    expect(result).toMatchObject({ status: "done", message: "Done. I did not need to read r1 12000." });
  });
});

describe("KeptAnswers", () => {
  it("drops the oldest answers past the cap and refuses one bigger than the cap", () => {
    const kept = new KeptAnswers(100); // 50 characters
    expect(kept.keep("x".repeat(20))).toBe("r1");
    expect(kept.keep("y".repeat(20))).toBe("r2");
    expect(kept.keep("z".repeat(20))).toBe("r3");
    expect(kept.get("r1")).toBeUndefined();
    expect(kept.get("r2")).toBe("y".repeat(20));
    expect(kept.size).toBe(80);
    expect(kept.keep("w".repeat(51))).toBeNull();
    expect(kept.get("r3")).toBe("z".repeat(20));
  });

  it("reads a range, clamped to the answer and to the most a read may return", () => {
    const kept = new KeptAnswers();
    const id = kept.keep("0123456789")!;
    expect(readKept(kept, { id, start: 4, length: 3 }, 100)).toBe("[r1, characters 4 to 7 of 10]\n456\n[3 more characters; to read on, reply with only: read r1 7]");
    expect(readKept(kept, { id, start: 8, length: null }, 100)).toBe("[r1, characters 8 to 10 of 10]\n89\n[end of answer]");
    expect(readKept(kept, { id, start: 0, length: 50 }, 4)).toContain("0123\n[6 more characters");
  });

  it("parses only replies made of read lines", () => {
    expect(readRequestsIn("read r2 100\n`read r3 0 500`")).toEqual([{ id: "r2", start: 100, length: null }, { id: "r3", start: 0, length: 500 }]);
    expect(readRequestsIn("Summary: read r2 100")).toBeNull();
    expect(readRequestsIn("read r2 100\nand then done")).toBeNull();
    expect(readRequestsIn("")).toBeNull();
  });
});

describe("readGate", () => {
  it("holds back a reply that may be a read, and lets other text through as it streams", () => {
    expect(mayBeReadRequest("rea")).toBe(true);
    expect(mayBeReadRequest("read r1 12000\nread r")).toBe(true);
    expect(mayBeReadRequest("Read the")).toBe(false);

    const shown: string[] = [];
    const read = readGate((d) => shown.push(d));
    read.onText?.("read r");
    read.onText?.("1 12000");
    read.end(true);
    expect(shown).toEqual([]);

    const words = readGate((d) => shown.push(d));
    words.onText?.("Re");
    words.onText?.("ady. ");
    words.onText?.("Done.");
    words.end(false);
    expect(shown).toEqual(["Ready. ", "Done."]);

    const held = readGate((d) => shown.push(d));
    held.onText?.("re");
    held.end(false);
    expect(shown.at(-1)).toBe("re");
  });
});

describe("shortenToolResults", () => {
  it("points a shortened answer at its kept full text", () => {
    const long = "q".repeat(5_000);
    const messages: LlmMessage[] = [{ role: "tool", parts: [{ type: "tool-result", callId: "c1", output: long }] }];
    const kept = new KeptAnswers();
    expect(shortenToolResults(messages, (_callId, output) => kept.keep(output))).toBe(1);
    const part = messages[0]!.parts[0] as { output: string };
    expect(part.output).toContain("[... 4000 more characters cut to save context; the full answer is kept as r1: to read on, reply with only: read r1 1000]");
    expect(kept.get("r1")).toBe(long);
  });
});
