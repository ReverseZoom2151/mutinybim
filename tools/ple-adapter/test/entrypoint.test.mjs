// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as tcpServer } from "node:net";
import { createHash } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve as resolvePath } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { promisify } from "node:util";
import { WebSocket } from "ws";
import { parseDiagnostics } from "../diagnostics.mjs";

const rev = process.env.PLE_TEST_INSTALLED_REVISION;
const mode = process.env.MUTINY_MODE;
const expectedSchema = process.env.PLE_TEST_IFC_SCHEMA ?? "IFC4X3_ADD2";
const exec = promisify(execFile);

async function socketAt(port, child) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (child.exitCode !== null) throw new Error("The generated entry quit before listening.");
    const socket = new WebSocket(`ws://127.0.0.1:${port}`);
    try { await once(socket, "open"); return socket; }
    catch {
      socket.terminate();
      await wait(100);
    }
  }
  throw new Error("The generated entry did not listen in time.");
}

test("the built submission boots its exact entrypoint and speaks PLE v1 with the selected tool surface", {
  skip: !rev || !["baseline", "mutiny"].includes(mode), timeout: 120_000,
}, async () => {
  const content = "synthetic output";
  const taskDir = await mkdtemp(join(tmpdir(), "ple-entry-source-"));
  const source = "Issue B supersedes A and is current for coordination.";
  await Promise.all([
    writeFile(join(taskDir, "authority.txt"), source),
    writeFile(join(taskDir, "issue-A.txt"), "Old issue A"),
    writeFile(join(taskDir, "issue-B.txt"), "Updated issue B"),
  ]);
  const messages = [];
  const parsedTool = (request, id) => JSON.parse(request.messages.find((m) => m.tool_call_id === id).content);
  const call = (id, name, args) => ({ index: 0, id, function: { name, arguments: JSON.stringify(args) } });
  const bodyFor = (turn, request) => {
    if (turn === 1) return { tool_calls: [
      call("evidence", "task_source_evidence", { root: ".", path: "authority.txt", locator: { kind: "lines", first: 1 } }),
      { ...call("pin-a", "task_source_evidence", { root: ".", path: "issue-A.txt" }), index: 1 },
      { ...call("pin-b", "task_source_evidence", { root: ".", path: "issue-B.txt" }), index: 2 },
      { ...call("proof", "task_write_text", { path: "proof.txt", text: content }), index: 3 },
    ] };
    if (turn === 2) {
      const authority = parsedTool(request, "evidence");
      const [a, b] = ["pin-a", "pin-b"].map((id) => parsedTool(request, id));
      const cite = { path: authority.path, sha256: authority.sha256, locator: authority.locator, quote: authority.read.text };
      return { tool_calls: [call("review", "task_review_revisions", {
        root: ".", scope: "Synthetic coordination issue", candidates: [a.path, b.path],
        decisions: [{ target: a.path, targetSha256: a.sha256, disposition: "superseded", replacedBy: b.path, cite },
          { target: b.path, targetSha256: b.sha256, disposition: "current", cite }],
      })] };
    }
    if (mode === "baseline") return { content: "One synthetic artifact written." };
    const model = "native.model.json";
    if (turn === 3) return { tool_calls: [call("new", "mutiny_new", { model })] };
    if (turn === 4) return { tool_calls: [call("levels", "mutiny_inspect", { model, mode: "query", kind: "level" })] };
    if (turn === 5 || turn === 6) {
      const levelId = parsedTool(request, "levels").data.rows[0].id;
      const commands_json = JSON.stringify([{ type: "create_element", elementId: "service-bay-wall", levelId,
        kind: "wall", placement: { kind: "line", start: { x: 100, y: 200 }, end: { x: 1200, y: 200 } }, size: { thicknessMm: 150, heightMm: 2700 } }]);
      return { tool_calls: [call(turn === 5 ? "preview" : "apply", "mutiny_edit", { model, commands_json, apply: turn === 6 })] };
    }
    if (turn === 7) return { tool_calls: [call("export", "mutiny_export", { model, file: "service-bay.ifc", schema: expectedSchema })] };
    if (turn === 8) return { tool_calls: [call("publish", "mutiny_publish", { file: "service-bay.ifc", path: "out/service-bay.ifc" })] };
    if (turn === 9) return { tool_calls: [call("verify", "task_verify_artifact", {
      path: "out/service-bay.ifc", format: "ifc", schema: expectedSchema, expectedSha256: parsedTool(request, "publish").sha256,
    })] };
    return { content: "Synthetic evidence and a native IFC artifact written." };
  };
  const model = createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/v1/chat/completions");
      assert.equal(req.headers.authorization, "Bearer container-smoke-only");
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const received = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      assert.equal(received.stream, true);
      messages.push(received);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta: bodyFor(messages.length, received) }], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
    } catch (error) {
      res.writeHead(400).end(String(error));
    }
  });
  model.listen(0, "127.0.0.1");
  await once(model, "listening");
  const probe = tcpServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const entry = fileURLToPath(new URL("../serve.mjs", import.meta.url));
  const child = spawn(process.execPath, [entry], { stdio: ["ignore", "ignore", "pipe"], env: {
    PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), MODEL_NAME: "container-smoke-only",
    MODEL_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`, MODEL_API_KEY: "container-smoke-only",
    MUTINY_MODE: mode, MUTINY_REPO: process.env.PLE_TEST_MUTINY_REPO, MUTINY_REVISION: rev,
  } });
  child.stderr.resume();
  const closed = once(child, "close");
  let socket;
  try {
    socket = await socketAt(port, child);
    const seen = [];
    let diagnostics;
    const finished = new Promise((resolve, reject) => {
      socket.on("error", reject);
      socket.on("message", async (frame) => {
        try {
          const row = JSON.parse(String(frame));
          seen.push(row.type);
          if (row.type === "exec") {
            const result = await exec("bash", ["-c", row.command], { cwd: taskDir });
            socket.send(JSON.stringify({ type: "result", id: row.id, exit_code: 0, output: result.stdout }));
          } else if (row.type === "write_file") {
            const target = resolvePath(taskDir, row.path);
            assert(!relative(taskDir, target).startsWith(".."));
            const bytes = Buffer.from(row.content_b64, "base64");
            if (row.path === "proof.txt") assert.equal(bytes.toString("utf8"), content);
            await mkdir(dirname(target), { recursive: true });
            await (row.append ? appendFile : writeFile)(target, bytes);
            socket.send(JSON.stringify({ type: "result", id: row.id, ok: true }));
          } else if (row.type === "done") resolve(row);
          else if (row.type === "log") diagnostics = parseDiagnostics("harness: " + row.text);
          else assert.equal(row.type, "usage");
        } catch (error) { reject(error); }
      });
    });
    socket.send(JSON.stringify({ type: "task", protocol: 1, session: "container-entry-smoke",
      instruction: "Create the requested synthetic artifact.", workdir: "/app", limits: { agent_timeout_sec: 90 }, mcp_servers: [] }));
    await finished;
    assert.deepEqual(seen.slice(0, 5), ["usage", "exec", "exec", "exec", "write_file"]);
    assert.equal(messages.length, mode === "baseline" ? 3 : 10);
    assert.equal(messages[0].messages.at(-1).content, "Create the requested synthetic artifact.");
    const inspected = JSON.parse(messages[1].messages.find((m) => m.tool_call_id === "evidence").content);
    assert.equal(inspected.read.text, source);
    assert.match(inspected.sha256, /^sha256:[a-f0-9]{64}$/u);
    assert.equal(parsedTool(messages[2], "review").current, "issue-B.txt");
    assert.equal(parsedTool(messages[2], "review").rows[0].disposition, "superseded");
    assert.equal(diagnostics?.state, "captured");
    assert.equal(diagnostics.tools.task_source_evidence.ok, 3);
    assert.equal(diagnostics.tools.task_review_revisions.ok, 1);
    const names = messages[0].tools.map((value) => value.function.name);
    assert(names.includes("task_write_text"));
    assert.equal(names.includes("mutiny_new"), mode === "mutiny");
    if (mode === "mutiny") {
      const final = messages.at(-1);
      assert.equal(parsedTool(final, "preview").observedSaved, false);
      assert.equal(parsedTool(final, "apply").observedSaved, true);
      assert.equal(parsedTool(final, "publish").ok, true);
      const artifact = await readFile(join(taskDir, "out/service-bay.ifc"));
      assert.match(artifact.toString("utf8"), /=IFCWALL(?:STANDARDCASE)?\(/u);
      const verified = parsedTool(final, "verify");
      assert.equal(verified.schema, expectedSchema);
      assert.equal(verified.sha256, "sha256:" + createHash("sha256").update(artifact).digest("hex"));
      assert.equal(parsedTool(final, "export").verifiedHeaderSchema, expectedSchema);
      assert.equal(diagnostics.tools.mutiny_publish.ok, 1);
      if (process.env.PLE_SYNTHETIC_PROOF_DIR) {
        await writeFile(join(process.env.PLE_SYNTHETIC_PROOF_DIR, "service-bay.ifc"), artifact, { flag: "wx" });
        await writeFile(join(process.env.PLE_SYNTHETIC_PROOF_DIR, "service-bay.json"), JSON.stringify({
          transfer: parsedTool(final, "publish"), export: parsedTool(final, "export"), check: verified,
        }, null, 2), { flag: "wx" });
      }
    } else assert.deepEqual(seen, ["usage", "exec", "exec", "exec", "write_file", "usage", "exec", "usage", "log", "done"]);
  } finally {
    socket?.terminate();
    child.kill();
    await closed;
    model.closeAllConnections();
    await new Promise((resolve) => model.close(resolve));
    await rm(taskDir, { recursive: true, force: true });
  }
});
