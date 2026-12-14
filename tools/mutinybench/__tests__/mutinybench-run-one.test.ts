/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, type ModelState } from "@permitzip/bim-kernel";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAgent } from "../agent-process";
import { scoreRunFolder } from "../check-run";
import { runOne } from "../run-one";
import { startSession } from "../session";

jest.mock("../agent-process", () => ({ runAgent: jest.fn() }));
jest.mock("../session", () => ({ startSession: jest.fn() }));

test.each([false, true])("a model-service 429 only flags runner_down if a script runner also failed (%s)", async (runnerFailed) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-usage-"));
  const model: ModelState = { modelId: "empty", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let send: NonNullable<Parameters<typeof startSession>[0]["onWire"]> | undefined;
  jest.mocked(startSession).mockImplementation(async (options) => {
    send = options.onWire;
    return {
      url: "http://127.0.0.1:1000/mcp",
      head: async () => model,
      checkRunner: async () => ({ ok: true, status: "reported", message: "", ms: 1 }),
      close: async () => {},
    };
  });
  jest.mocked(runAgent).mockImplementation(async () => {
    if (runnerFailed) {
      send?.({ dir: "in", session: 1, message: { id: 1, method: "tools/call", params: { name: "bim_run_script", arguments: {} } } });
      send?.({ dir: "out", session: 1, message: { id: 1, result: { content: [{ type: "text", text: JSON.stringify({ status: "stopped", code: "runner_error", message: "The script process exited before it was ready" }) }] } } });
    }
    const stdout = JSON.stringify({ type: "result", is_error: true, terminal_reason: "api_error", api_error_status: 429, api_error: "usage_limit_reached", result: "Limit reached." });
    return { code: 1, signal: null, timed_out: false, stdout, command_not_found: false, spawn_error: null, wall_ms: 1, stdout_truncated: false };
  });
  try {
    const summary = await runOne({
      runId: "usage-flag", runDir: dir, request: { id: "T-01", request: "Nothing to do.", model: "empty", task: "test", clarity: "test", discipline: "test", setup_script: null },
      rep: 1, agentName: "stub", commandTemplate: "stub", promptTemplate: "{request}", timeLimitS: 10, approve: "auto",
      repoRoot: dir, model: async () => model, stdioCommand: () => ({ command: "stub", line: "stub", args: [] }),
    });
    expect(summary.attribution).toBe("environment");
    expect(summary.flags.runner_down).toBe(runnerFailed);
    expect(summary.environment?.tool).toBe(runnerFailed ? "bim_run_script" : "agent");
    if (!runnerFailed) expect(summary.environment?.source).toBe("agent_service");
    const folder = path.join(dir, "T-01", "1");
    const saved = JSON.parse(readFileSync(path.join(folder, "summary.json"), "utf8")) as unknown;
    const final = JSON.parse(readFileSync(path.join(folder, "trace.jsonl"), "utf8").trim().split("\n").at(-1) ?? "{}") as unknown;
    expect(saved).toMatchObject({ attribution: "environment", flags: { runner_down: runnerFailed } });
    expect(final).toMatchObject({ type: "run_end", attribution: "environment", flags: { runner_down: runnerFailed } });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("an overlay cannot weaken the original artifact rubric when only the saved summary survives", async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mutinybench-summary-"));
  const model: ModelState = { modelId: "empty", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const drawing = { from: "workspace", path: "out.dxf", format: "dxf" } as const;
  const request = {
    id: "D-01", request: "Two lines.", model: "empty", task: "artifact", clarity: "test", discipline: "test", setup_script: null,
    artifact_expectations: [{ ...drawing, proof: { entities: { LINE: 2 } } }], require_unchanged_model: true,
  };
  jest.mocked(startSession).mockResolvedValue({
    url: "http://127.0.0.1:1000/mcp", head: async () => model,
    checkRunner: async () => ({ ok: true, status: "reported", message: "", ms: 1 }), close: async () => {},
  });
  jest.mocked(runAgent).mockImplementation(async ({ cwd }) => {
    writeFileSync(path.join(cwd, drawing.path), "0\nSECTION\n2\nENTITIES\n0\nLINE\n10\n0\n20\n0\n11\n10\n21\n10\n0\nENDSEC\n0\nEOF\n");
    return { code: 0, signal: null, timed_out: false, stdout: "done", command_not_found: false, spawn_error: null, wall_ms: 1, stdout_truncated: false };
  });
  try {
    await runOne({
      runId: "summary", runDir: dir, request, rep: 1, agentName: "stub", commandTemplate: "stub", promptTemplate: "{request}",
      timeLimitS: 10, approve: "auto", repoRoot: dir, model: async () => model,
      stdioCommand: () => ({ command: "stub", line: "stub", args: [] }),
    });
    const folder = path.join(dir, request.id, "1");
    rmSync(path.join(folder, "trace.jsonl"));
    const replacement = { ...request, artifact_expectations: [{ ...drawing, proof: { entities: { LINE: 1 } } }], require_unchanged_model: false };
    const manifest = { agent_name: "stub", agent_builtin: false, request_set_sha256: "a".repeat(64) };
    const score = scoreRunFolder(dir, manifest, { name: "replacement", text: Buffer.from(JSON.stringify(replacement) + "\r\n") });
    expect(JSON.parse(readFileSync(path.join(folder, "checks.json"), "utf8"))).toMatchObject({
      verdict: "fail", required: { ids: ["model.unchanged", "artifacts[0]"], unchecked: [], missing: [] },
      checks_from_sha256: score.sources.overlay?.sha256, recheck: { verdict: "pass" },
    });
    scoreRunFolder(dir, manifest, null);
    const checks = path.join(folder, "checks.json");
    const previous = readFileSync(checks, "utf8");
    expect(JSON.parse(previous)).toMatchObject({ checks_from: "summary", verdict: "fail" });

    // A legacy summary kept observed facts but omitted the original rules.
    const file = path.join(folder, "summary.json");
    const legacy = JSON.parse(readFileSync(file, "utf8"));
    delete legacy.required_checks;
    delete legacy.request.artifact_expectations;
    writeFileSync(file, JSON.stringify(legacy));
    expect(() => scoreRunFolder(dir, manifest, { name: "replacement", text: JSON.stringify(replacement) })).toThrow("Restore the original trace");
    expect(readFileSync(checks, "utf8")).toBe(previous);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
