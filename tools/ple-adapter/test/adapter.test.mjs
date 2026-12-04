// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { WebSocket } from "ws";
import { modelClient } from "../agent.mjs";
import { compareRuns } from "../compare-runs.mjs";
import { parseDiagnostics } from "../diagnostics.mjs";
import { makeMutinySession } from "../mutiny.mjs";
import { DEFAULT_REVISION, prepareEntry } from "../prepare-entry.mjs";
import { startServer } from "../serve.mjs";
import { inspectWorkspace } from "../workspace.mjs";

const exec = promisify(execFile);

test("paired results do not turn unmeasured tasks, unknown cost, or low grades into inferred engineering failures", () => {
  const metadata = { model: "google-cloud/example", judge_model: "sample-judge", tasks_repo: "sample/dev", tasks_revision: "7".repeat(40) };
  const usage = { input_tokens: 1000, output_tokens: 1000, cache_read_tokens: 250 };
  const a = { ...metadata, tasks: [{ id: "sample-a", measured: true, score: 0.3, tokens: usage }, { id: "sample-b", measured: false, score: 0, kind: "evaluator" }] };
  const b = { ...metadata, tasks: [{ id: "sample-b", measured: true, score: 1, tokens: usage }, { id: "sample-a", measured: true, score: 0.5 }] };
  const r = compareRuns(a, b, { model: metadata.model, currency: "USD", rateDate: "2026-12-01", inputPerMillion: 3, outputPerMillion: 15, cacheReadPerMillion: 0.3 });
  assert.equal(r.pairedMeanDelta, 0.2);
  assert.equal(r.measuredPairs, 1);
  assert.equal(r.complete, false);
  assert.equal(r.rows[0].baseline.modelCostUsd, 0.017325);
  assert.equal(r.rows[0].mutiny.modelCostUsd, null);
  assert.equal(r.rows[0].baseline.hardCheck, "not reported by the summary");
  assert.equal(r.rows[1].baseline.outcome, "evaluator fault");
  assert.equal(r.rows[1].delta, null);
  assert.throws(() => compareRuns(a, { ...b, tasks_revision: "8".repeat(40) }), /same pinned task dataset/u);
  assert.throws(() => compareRuns(a, { ...b, tasks: b.tasks.slice(1) }), /exact paired task selections/u);
});

test("workspace inspection exposes unreviewed revision clues and rereads exact output format without declaring compliance", { skip: process.platform === "win32" }, async () => {
  const tmp = await mkdtemp(join(tmpdir(), "mutiny-ple-inspect-"));
  const task = { request: async ({ command }) => {
    try { return { exit_code: 0, output: (await exec("bash", ["-c", command], { cwd: tmp })).stdout }; }
    catch (err) { return { exit_code: err.code, output: err.stdout }; }
  } };
  try {
    await mkdir(join(tmp, "project", "grading"), { recursive: true });
    await writeFile(join(tmp, "project", "A-01_REV_B_SUPERSEDED.pdf"), "No inspection of contents.");
    await writeFile(join(tmp, "project", "grading", "reference.json"), "{}");
    await writeFile(join(tmp, "project", "data.json"), '{"width":850}');
    await writeFile(join(tmp, "project", "solution.py"), 'from pathlib import Path\nPath("result.json").write_bytes(Path("data.json").read_bytes())\n');
    await writeFile(join(tmp, "wrong.ifc"), "ISO-10303-21;\nFILE_SCHEMA(('IFC4X3_ADD2'));\nEND-ISO-10303-21;\n");
    const inventory = await inspectWorkspace(task, "task_inventory", { root: "project" });
    assert.equal(inventory.ok, true, JSON.stringify(inventory));
    assert.deepEqual(inventory.rows[0], { path: "A-01_REV_B_SUPERSEDED.pdf", type: "document", bytes: 26, clues: ["superseded"], revisionClue: "B", authority: "unreviewed" });
    assert.equal(inventory.rows.length, 3);
    assert.equal(inventory.filesRead, false);
    const wrong = await inspectWorkspace(task, "task_verify_artifact", { path: "wrong.ifc", format: "ifc", schema: "IFC4" });
    assert.equal(wrong.ok, false);
    const replay = await inspectWorkspace(task, "task_replay_generator", { root: "project", script: "solution.py", inputs: ["data.json"], output: "result.json", format: "json" });
    assert.equal(replay.ok, true, JSON.stringify(replay));
    assert.equal(replay.replayed, true);
    assert.match(replay.sha256, /^sha256:[a-f0-9]{64}$/u);
    assert(!(await readdir(join(tmp, "project"))).includes("result.json"));
    assert.equal((await inspectWorkspace(task, "task_replay_generator", { root: "project", script: "solution.py", inputs: [], output: "data.json", format: "json" })).ok, false);
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test("prepares paired standalone entries without data or credentials and never reuses a directory", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "mutiny-ple-test-"));
  try {
    const baseline = await prepareEntry({ output: join(tmp, "baseline"), mode: "baseline" });
    const mutiny = await prepareEntry({ output: join(tmp, "mutiny"), mode: "mutiny" });
    const files = await readdir(baseline);
    assert.deepEqual(files, await readdir(mutiny));
    assert(!files.some((f) => /artifacts|test|\.env/u.test(f)));
    assert(!String(await readFile(join(baseline, "install.sh"))).includes("\r"));
    const a = await readFile(join(baseline, "submission.yaml"), "utf8"), b = await readFile(join(mutiny, "submission.yaml"), "utf8");
    assert.equal(a.replaceAll("baseline", "mutiny"), b);
    assert(b.includes(DEFAULT_REVISION));
    for (const f of files.filter((f) => f !== "submission.yaml")) assert.deepEqual(await readFile(join(baseline, f)), await readFile(join(mutiny, f)));
    await assert.rejects(prepareEntry({ output: mutiny, mode: "mutiny" }), { code: "EEXIST" });
  } finally { await rm(tmp, { recursive: true, force: true }); }
});

test("both entries send identical model context and use real WebSocket result/usage/terminal frames", async () => {
  const observations = [];
  for (const withMutiny of [false, true]) {
    const source = [];
    const server = startServer({ port: 0, host: "127.0.0.1", model: "local-mock",
      complete: async (messages, tools) => {
        source.push({ messages: structuredClone(messages), names: tools.map((t) => t.function.name) });
        if (messages.length === 2) return { message: { role: "assistant", content: null,
          tool_calls: [{ id: "write", type: "function", function: { name: "task_write_text", arguments: JSON.stringify({ path: "out/result.txt", text: "proof" }) } }] },
        usage: { prompt_tokens: 14, completion_tokens: 5 } };
        return { message: { role: "assistant", content: "Wrote and returned the requested file." } };
      },
      ...(withMutiny ? { mutinyFactory: () => ({ definitions: [{ function: { name: "mutiny_mock" } }], dispose: () => undefined }) } : {}),
    });
    await once(server, "listening");
    const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`);
    try {
      await once(client, "open");
      const received = [], terminal = new Promise((resolve) => client.on("message", (data) => {
        const reply = JSON.parse(String(data));
        received.push(reply);
        if (reply.type === "done" || reply.type === "error") resolve(reply);
        if (reply.type === "write_file") client.send(JSON.stringify({ type: "result", id: reply.id, ok: true, size: 5 }));
      }));
      client.send(JSON.stringify({ type: "task", protocol: 1, session: "synthetic", workdir: "/app", instruction: "Write proof to out/result.txt", limits: { agent_timeout_sec: 5 }, mcp_servers: [] }));
      const ended = await terminal;
      assert.equal(ended.type, "done");
      assert.deepEqual(received.map((row) => row.type), ["usage", "write_file", "log", "done"]);
      assert.equal(Buffer.from(received[1].content_b64, "base64").toString(), "proof");
      const observed = parseDiagnostics("harness: " + received[2].text);
      assert.equal(observed.state, "captured");
      assert.deepEqual(observed.model, { started: 2, completed: 2, failed: 0 });
      assert.equal(observed.usage.input.reported, 1);
      assert.equal(observed.usage.cached.reported, 0);
      assert.equal(observed.tools.task_write_text.ok, 1);
      assert.match(observed.context.initialMessages, /^sha256:[a-f0-9]{64}$/u);
      assert.match(source[1].messages.at(-1).content, /"ok":true/u);
      observations.push({ source, context: observed.context });
    } finally { client.close(); await new Promise((resolve) => server.close(resolve)); }
  }
  assert.deepEqual(observations[0].source[0].messages, observations[1].source[0].messages);
  assert.deepEqual(observations[1].source[0].names, [...observations[0].source[0].names, "mutiny_mock"]);
  assert.deepEqual(observations[0].context, observations[1].context);
});

test("streams model results and reports tokens without treating cancelled or clipped deltas as finished", async () => {
  const frames = [
    { choices: [{ delta: { tool_calls: [{ index: 0, id: "call-1", function: { name: "task_write_text", arguments: '{"path":' } }] } }] },
    { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"proof.txt","text":"ok"}' } }] } }] },
    { choices: [], usage: { prompt_tokens: 2, completion_tokens: 3 } },
  ];
  const complete = modelClient({ model: "mock", baseUrl: "https://example.test/v1", key: "fake-key-only",
    request: async (endpoint, opts) => {
      assert.equal(String(endpoint), "https://example.test/v1/chat/completions");
      assert.equal(opts.redirect, "error");
      return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n");
    } });
  const result = await complete([], [], new AbortController().signal);
  assert.deepEqual(JSON.parse(result.message.tool_calls[0].function.arguments), { path: "proof.txt", text: "ok" });
  assert.equal(result.usage.completion_tokens, 3);
});

test("native bridge previews and saves through the real Mutiny CLI, validates schema limits, and publishes exact IFC bytes", { skip: !process.env.PLE_TEST_MUTINY_REPO }, async () => {
  const evaluator = await mkdtemp(join(tmpdir(), "mutiny-evaluator-test-"));
  const toFile = (name) => {
    const target = resolve(evaluator, name);
    assert(!relative(evaluator, target).startsWith(".."));
    return target;
  };
  const task = { signal: new AbortController().signal, request: async (frame) => {
    if (frame.type === "exec") {
      try { return { exit_code: 0, output: (await exec("bash", ["-c", frame.command], { cwd: evaluator })).stdout }; }
      catch (err) { return { exit_code: err.code, output: err.stdout }; }
    }
    assert.equal(frame.type, "write_file");
    const path = toFile(frame.path);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, Buffer.from(frame.content_b64, "base64"), { flag: frame.append ? "a" : "w" });
    return { ok: true };
  } };
  const session = await makeMutinySession({ repo: process.env.PLE_TEST_MUTINY_REPO, commit: DEFAULT_REVISION, task });
  try {
    const model = "native.model.json";
    const made = await session.call("mutiny_new", { model });
    assert.equal(made.ok, true, JSON.stringify(made));
    const levels = await session.call("mutiny_inspect", { model, mode: "query", kind: "level" });
    assert.equal(levels.ok, true, JSON.stringify(levels));
    const levelId = levels.data.rows[0].id;
    const arguments_ = { model, commands_json: JSON.stringify([{ type: "create_element", elementId: "ple-proof-wall", levelId,
      kind: "wall", placement: { kind: "line", start: { x: 100, y: 200 }, end: { x: 1200, y: 200 } }, size: { thicknessMm: 150, heightMm: 2700 } }]) };
    const staged = await session.call("mutiny_edit", { ...arguments_, apply: false });
    assert.equal(staged.data?.status, "previewed", JSON.stringify(staged));
    assert.equal(staged.observedSaved, false);
    const before = await session.call("mutiny_inspect", { model, mode: "query", kind: "wall" });
    assert.equal(before.data.total, 0);
    const saved = await session.call("mutiny_edit", { ...arguments_, apply: true });
    assert.equal(saved.observedSaved, true, JSON.stringify(saved));
    const after = await session.call("mutiny_inspect", { model, mode: "query", kind: "wall" });
    assert.equal(after.data.rows[0].id, "ple-proof-wall");
    await assert.rejects(session.call("mutiny_export", { model, file: "refused.ifc", schema: "IFC4" }), /does not provide IFC4/u);
    const exported = await session.call("mutiny_export", { model, file: "proof.ifc" });
    assert.equal(exported.ok, true, JSON.stringify(exported));
    const spec = { file: "proof.ifc", path: "deliverable/proof.ifc" };
    const published = await session.call("mutiny_publish", spec);
    assert.equal(published.ok, true, JSON.stringify(published));
    assert.equal(published.independentlyReopened, false);
    const step = await readFile(toFile(spec.path), "utf8");
    assert.match(step, /FILE_SCHEMA\(\('IFC4X3_ADD2'\)\)/u);
    assert.match(step, /=IFCWALL(?:STANDARDCASE)?\(/u);
    await assert.rejects(session.call("mutiny_publish", spec), /did not confirm/u);
    assert.equal(await readFile(toFile(spec.path), "utf8"), step);
    assert.deepEqual(await readdir(dirname(toFile(spec.path))), ["proof.ifc"]);
  } finally { await session.dispose(); await rm(evaluator, { recursive: true, force: true }); }
});
