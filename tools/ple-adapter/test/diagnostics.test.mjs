// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { WebSocket } from "ws";
import { compareRuns } from "../compare-runs.mjs";
import { makeCounters, ObservedToolFailure, parseDiagnostics } from "../diagnostics.mjs";
import { ModelCallFailed } from "../protocol.mjs";
import { collectRunDiagnostics } from "../run-diagnostics.mjs";
import { startServer } from "../serve.mjs";

const prompt = "Synthetic private control, not a telemetry field";
const task = { type: "task", protocol: 1, session: "test", workdir: "/app", instruction: prompt, limits: { agent_timeout_sec: 10 } };
const call = (name, args = {}) => ({ id: name, type: "function", function: { name, arguments: JSON.stringify(args) } });

async function observe(options, answer) {
  const server = startServer({ port: 0, host: "127.0.0.1", model: "test", ...options });
  await once(server, "listening");
  const socket = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
  const frames = [];
  try {
    await once(socket, "open");
    const finished = new Promise((resolve, reject) => {
      socket.on("error", reject);
      socket.on("message", (frame) => {
        try {
          const row = JSON.parse(String(frame));
          frames.push(row);
          if (row.id && answer) socket.send(JSON.stringify({ type: "result", id: row.id, ...answer }));
          if (row.type === "done" || row.type === "error") resolve();
        } catch (error) { reject(error); }
      });
    });
    socket.send(JSON.stringify(task));
    await finished;
    const lines = frames.filter((row) => row.type === "log");
    assert.equal(lines.length, 1);
    assert(!JSON.stringify(lines).includes(prompt));
    return { frames, diagnostics: parseDiagnostics("harness: " + lines[0].text) };
  } finally { socket.close(); await new Promise((resolve) => server.close(resolve)); }
}

test("live protocol counts observed failures and token coverage without treating tool failures as the official grade", { timeout: 15_000 }, async () => {
  let turn = 0;
  const live = await observe({
    mutinyFactory: () => ({
      definitions: [{ function: { name: "mutiny_export" } }],
      call: () => { throw new ObservedToolFailure(prompt, "unsupported_artifact"); },
      dispose: async () => {},
    }),
    complete: async () => {
      turn += 1;
      if (turn === 1) return {
        message: { role: "assistant", tool_calls: [call("mutiny_export"), call("task_verify_artifact", { path: "proof.ifc", format: "ifc" }),
          call("unknown-request")], content: null },
        usage: { prompt_tokens: 100, completion_tokens: 15, prompt_tokens_details: { cached_tokens: 0 } },
      };
      return { message: { role: "assistant", content: "Synthetic answer" }, usage: { prompt_tokens: 200, completion_tokens: 20 } };
    },
  }, { exit_code: 0, output: '{"ok":false,"ifc":{"available":false}}' });
  const reported = live.diagnostics;
  assert.equal(reported.state, "captured");
  assert.equal(reported.ending, "completed");
  assert.equal(reported.tools.mutiny_export.unsupported_artifact, 1);
  assert.equal(reported.tools.task_verify_artifact.unsupported_artifact, 1);
  assert.equal(reported.tools.unknown.tool_error, 1);
  assert.deepEqual(reported.usage, { input: { reported: 2, tokens: 300 }, output: { reported: 2, tokens: 35 }, cached: { reported: 1, tokens: 0 } });
  const error = await observe({ complete: async () => { throw new ModelCallFailed("A synthetic provider refusal."); } });
  assert.equal(error.diagnostics.ending, "model_error");
  assert.deepEqual(error.diagnostics.model, { started: 1, completed: 0, failed: 1 });
  assert.deepEqual(error.frames.map((row) => row.type), ["log", "error"]);
  const cap = await observe({ maxTurns: 1, complete: async () => ({ message: { role: "assistant", tool_calls: [call("unknown-request")] } }) });
  assert.equal(cap.diagnostics.ending, "turn_limit");
});

test("paired diagnostics are confined, distinguish explicit zero from missing, and exclude disagreeing receipts", async () => {
  const root = await mkdtemp(join(tmpdir(), "ple-report-observation-"));
  const aFile = join(root, "first", "results.json"), bFile = join(root, "second", "results.json");
  const names = { baseline: "mutiny-ple-baseline", mutiny: "mutiny-ple-mutiny" };
  const base = { model: "google-cloud/test", judge_model: "ref", tasks_repo: "sample/dev", tasks_revision: "7".repeat(40) };
  const row = (id, fields = {}) => ({ id, measured: true, score: 0.1, trial: `attempt/jobs/dev/${id}__1`, ...fields });
  const costs = { model: base.model, currency: "USD", rateDate: "2026-12-01", inputPerMillion: 3, outputPerMillion: 15 };
  const marker = (tokens, category, ending = "completed") => {
    const fake = makeCounters();
    fake.modelStarted();
    if (ending === "model_error") fake.modelEnded(false);
    else {
      fake.modelEnded(true);
      fake.usage(tokens);
      fake.tool("task_verify_artifact", category, 12.35);
    }
    return "harness: " + fake.line(ending);
  };
  const add = async (side, trial, text) => {
    const file = join(dirname(side), trial, "agent", side === aFile ? names.baseline + ".txt" : names.mutiny + ".txt");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, prompt + "\n" + text + "\n");
  };
  try {
    const aRows = [
      row("zero", { seconds: 3, tokens: { input: 1000, output: 1000 } }),
      row("missing", { seconds: 4, tokens: { input: 450, output: 200 } }),
      row("conflict", { tokens: { input: 170, output: 60 } }),
      row("evaluator", { kind: "evaluator", measured: false, score: 0, trial: "../outside" }),
      row("bad-log"),
    ];
    const bRows = aRows.map((entry) => ({ ...entry, score: entry.measured ? 0.4 : 0 }));
    const a = { ...base, submission: names.baseline, tasks: aRows };
    const b = { ...base, submission: names.mutiny, tasks: bRows };
    await add(aFile, aRows[0].trial, marker({ input: 1000, output: 1000, cached: 0 }, "ok"));
    await add(aFile, aRows[1].trial, marker({ input: 450, output: 200 }, "unsupported_artifact"));
    await add(aFile, aRows[2].trial, marker({ input: 171, output: 60, cached: 0 }, "verification_failed"));
    await add(bFile, bRows[2].trial, marker({}, "ok", "model_error"));
    await add(aFile, aRows[4].trial, marker({ input: 100, output: 100, cached: 0 }, "ok"));
    if (process.platform !== "win32") {
      const source = join(dirname(aFile), aRows[4].trial, "agent", names.baseline + ".txt");
      const external = join(root, "external.txt");
      await writeFile(external, marker({ input: 100, output: 100, cached: 0 }, "ok"));
      await rm(source);
      await symlink(external, source);
    }
    const [aDiagnostics, bDiagnostics] = await Promise.all([collectRunDiagnostics(aFile, a), collectRunDiagnostics(bFile, b)]);
    const report = compareRuns(a, b, costs, { baseline: aDiagnostics, mutiny: bDiagnostics });
    const byId = Object.fromEntries(report.rows.map((item) => [item.task, item]));
    assert.equal(byId.zero.baseline.tokens.cached, 0);
    assert.equal(byId.zero.baseline.tokenSources.cached, "adapter_usage");
    assert.equal(byId.zero.baseline.modelCostUsd, 0.018);
    assert.equal(byId.missing.baseline.modelCostUsd, null);
    assert.equal(byId.missing.baseline.artifactSelfChecks.unavailable, 1);
    assert.equal(byId.conflict.baseline.diagnostics.state, "usage_mismatch");
    assert.equal(byId.conflict.mutiny.modelCostStatus, "incomplete_model_calls");
    assert.equal(byId.evaluator.baseline.outcome, "evaluator fault");
    assert.equal(byId.evaluator.baseline.diagnostics.state, "invalid");
    if (process.platform !== "win32") assert.equal(byId["bad-log"].baseline.diagnostics.state, "invalid");
    assert.equal(byId.evaluator.delta, null);
    assert.equal(byId.zero.baseline.hardCheck, "not reported by the summary");
    assert(report.resources.baseline.tasksWithCostEstimate >= 1);
    assert.equal(report.resources.baseline.completeModelCostUsd, null);
    assert(!JSON.stringify(report).includes(prompt));
    assert(!JSON.stringify(report).includes(root));
  } finally { await rm(root, { force: true, recursive: true }); }
});
