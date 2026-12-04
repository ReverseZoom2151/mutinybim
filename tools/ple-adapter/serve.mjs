// SPDX-License-Identifier: Apache-2.0
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";
import { executeAgent, modelClient } from "./agent.mjs";
import { makeMutinySession } from "./mutiny.mjs";
import { attachTask, MAX_FRAME } from "./protocol.mjs";

export function startServer({ port, host = "0.0.0.0", complete, model, mutinyFactory, maxTurns }) {
  const server = new WebSocketServer({ host, port, maxPayload: MAX_FRAME, perMessageDeflate: false });
  server.on("connection", (ws) => attachTask(ws, async (task, message) => {
    const mutiny = mutinyFactory ? await mutinyFactory(task) : undefined;
    try { return await executeAgent({ task, message, complete, model, mutiny, maxTurns }); }
    finally { await mutiny?.dispose(); }
  }));
  return server;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { PORT, MODEL_NAME, MODEL_BASE_URL, MODEL_API_KEY, MUTINY_MODE, MUTINY_REPO, MUTINY_REVISION } = process.env;
  if (!Number.isSafeInteger(Number(PORT)) || Number(PORT) < 1 || Number(PORT) > 65535 || !MODEL_NAME || !MODEL_BASE_URL || !MODEL_API_KEY) {
    throw new Error("The evaluator must configure PORT, MODEL_NAME, MODEL_BASE_URL and MODEL_API_KEY.");
  }
  if (!["baseline", "mutiny"].includes(MUTINY_MODE) || !/^[a-f0-9]{40}$/u.test(MUTINY_REVISION ?? "") || !MUTINY_REPO) {
    throw new Error("Build a pinned baseline or Mutiny entry with the supplied materializer.");
  }
  if ((await readFile(`${MUTINY_REPO}/.ple-installed-revision`, "utf8")).trim() !== MUTINY_REVISION) throw new Error("Installed Mutiny does not match the entry's pin.");
  startServer({ port: Number(PORT), model: MODEL_NAME, complete: modelClient({ model: MODEL_NAME, baseUrl: MODEL_BASE_URL, key: MODEL_API_KEY }),
    ...(MUTINY_MODE === "mutiny" ? { mutinyFactory: (task) => makeMutinySession({ repo: MUTINY_REPO, task, commit: MUTINY_REVISION }) } : {}) });
}
