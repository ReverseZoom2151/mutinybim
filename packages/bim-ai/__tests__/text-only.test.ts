// SPDX-License-Identifier: Apache-2.0
//
// Text-only profiles: a model that cannot call tools is marked `toolCalls: false` with a source, a request that
// defines tools for it is refused before any HTTP call, a request without tools goes out, and the client says which
// profiles a task class may reach. Recorded replies only.

import {
  BUILT_IN_PROFILES, callsTools, createAiClient, createRouter, findProfile, textOnlyProfile, type AiEndpoint, type LlmRequest, type ToolSpec,
} from "../src";
import { chatSse, chatText, endpoint, fakeFetch, resolveSecret } from "./fixtures";

const ASK: LlmRequest = { messages: [{ role: "user", parts: [{ type: "text", text: "task" }] }], system: "sys" };
const TOOL: ToolSpec = { name: "bim_check_output", description: "Check a script.", inputSchema: { type: "object", properties: {} } };

const LOCAL: AiEndpoint = endpoint({ id: "local", stack: "ollama", baseUrl: "http://localhost:11434/v1", auth: { scheme: "none" },
  models: { coder: { upstreamId: "some-coder:7b" }, chat: { upstreamId: "some-chat:8b" } } });
const CODER = textOnlyProfile(findProfile("ollama", "some-coder:7b"), "assumed: served without a tool-call template");

describe("text-only profiles", () => {
  it("every built-in profile can call tools; a text-only copy keeps every other fact and cites its source", () => {
    expect(BUILT_IN_PROFILES.every(callsTools)).toBe(true);
    const base = findProfile("ollama", "some-coder:7b");
    expect(CODER).toEqual({ ...base, toolCalls: false, sources: { ...base.sources, toolCalls: "assumed: served without a tool-call template" } });
    expect(callsTools(CODER)).toBe(false);
    expect(() => textOnlyProfile(base, "  ")).toThrow(/needs a source/);
  });

  it("refuses a request with tools for a text-only model before sending, and sends one without", async () => {
    const f = fakeFetch([{ status: 200, body: chatSse(chatText("ok")) }]);
    const c = createAiClient({ endpoints: [LOCAL], profiles: [CODER], fetch: f.fetch, resolveSecret });
    await expect(c.complete({ ...ASK, logicalId: "coder", endpointId: "local", tools: [TOOL] })).rejects.toThrow(/cannot call tools/);
    expect(f.sent).toHaveLength(0);
    const reply = await c.complete({ ...ASK, logicalId: "coder", endpointId: "local" });
    expect(reply.text).toBe("ok");
    expect(f.sent[0]?.body.tools).toBeUndefined();
  });

  it("names the profiles a task class may reach, fallbacks included, without sending anything", () => {
    const f = fakeFetch([]);
    const router = createRouter({ routes: {
      script: [{ endpointId: "local", logicalId: "coder" }, { endpointId: "local", logicalId: "chat" }],
      default: [{ endpointId: "local", logicalId: "chat" }],
    } });
    const c = createAiClient({ endpoints: [LOCAL], profiles: [CODER], router, fetch: f.fetch, resolveSecret });
    expect(c.profilesFor?.("script").map((p) => [p.id, callsTools(p)])).toEqual([["ollama/some-coder:7b", false], ["ollama/some-chat:8b", true]]);
    expect(c.profilesFor?.("plan").map((p) => p.id)).toEqual(["ollama/some-chat:8b"]);
    const noRoute = createAiClient({ endpoints: [LOCAL], router: { routes: { script: [{ endpointId: "local", logicalId: "coder" }] } }, fetch: f.fetch });
    expect(noRoute.profilesFor?.("plan")).toEqual([]);
    expect(f.sent).toHaveLength(0);
  });
});
