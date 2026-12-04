// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createServer as tcpServer } from "node:net";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { test } from "node:test";
import { WebSocket } from "ws";

const rev = process.env.PLE_TEST_INSTALLED_REVISION;
const mode = process.env.MUTINY_MODE;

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
  skip: !rev || !["baseline", "mutiny"].includes(mode), timeout: 45_000,
}, async () => {
  const content = "synthetic output";
  const messages = [];
  const bodyFor = (first) => first
    ? { tool_calls: [{ index: 0, id: "proof", function: { name: "task_write_text", arguments: JSON.stringify({ path: "proof.txt", text: content }) } }] }
    : { content: "One synthetic artifact written." };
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
      res.end(`data: ${JSON.stringify({ choices: [{ delta: bodyFor(messages.length === 1) }], usage: { prompt_tokens: 3, completion_tokens: 2 } })}\n\ndata: [DONE]\n\n`);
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
    const finished = new Promise((resolve, reject) => {
      socket.on("error", reject);
      socket.on("message", (frame) => {
        try {
          const row = JSON.parse(String(frame));
          seen.push(row.type);
          if (row.type === "write_file") {
            assert.equal(row.path, "proof.txt");
            assert.equal(Buffer.from(row.content_b64, "base64").toString("utf8"), content);
            socket.send(JSON.stringify({ type: "result", id: row.id, ok: true }));
          } else if (row.type === "done") resolve(row);
          else assert.equal(row.type, "usage");
        } catch (error) { reject(error); }
      });
    });
    socket.send(JSON.stringify({ type: "task", protocol: 1, session: "container-entry-smoke",
      instruction: "Create the requested synthetic artifact.", workdir: "/app", limits: { agent_timeout_sec: 20 }, mcp_servers: [] }));
    await finished;
    assert.deepEqual(seen, ["usage", "write_file", "usage", "done"]);
    assert.equal(messages.length, 2);
    assert.equal(messages[0].messages.at(-1).content, "Create the requested synthetic artifact.");
    const names = messages[0].tools.map((value) => value.function.name);
    assert(names.includes("task_write_text"));
    assert.equal(names.includes("mutiny_new"), mode === "mutiny");
  } finally {
    socket?.terminate();
    child.kill();
    await closed;
    model.closeAllConnections();
    await new Promise((resolve) => model.close(resolve));
  }
});
