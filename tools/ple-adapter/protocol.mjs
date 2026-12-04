// SPDX-License-Identifier: Apache-2.0
// Protocol reference: https://github.com/google-research/ple/blob/main/docs/protocol.md
import { makeCounters } from "./diagnostics.mjs";

export const MAX_FRAME = 16 * 1024 * 1024;
export const MAX_FILE = 10_000_000;
export class TaskCancelled extends Error {}

export function wireText(value, field) {
  if (typeof value !== "string" || !value || value.includes("\0") || !value.isWellFormed()) {
    throw new Error(`${field} must be nonempty UTF-8 text.`);
  }
  return value;
}

/** One connection owns one task, bounded outstanding requests and one terminal frame. */
export function attachTask(socket, run) {
  const abort = new AbortController();
  const pending = new Map();
  const observed = makeCounters();
  let selected, next = 0, terminal = false, timer, exhausted = false;

  function send(message) {
    const text = JSON.stringify(message);
    if (Buffer.byteLength(text) > MAX_FRAME) throw new Error("This request exceeds the evaluator's frame limit.");
    if (socket.readyState !== 1) throw new TaskCancelled("The evaluator disconnected.");
    socket.send(text);
  }
  function stop(reason) {
    if (!abort.signal.aborted) abort.abort(new TaskCancelled(reason));
    for (const { reject } of pending.values()) reject(abort.signal.reason);
    pending.clear();
    clearTimeout(timer);
  }
  function finish(type, value, ending = type === "done" ? "completed" : "harness_error") {
    if (terminal) return;
    terminal = true;
    // Transport failures are not task data and should not echo arbitrary file or prompt text.
    try { if (selected) send({ type: "log", text: observed.line(exhausted && ending === "completed" ? "turn_limit" : ending) }); }
    catch { /* Diagnostics are not part of task completion. */ }
    try { send(type === "done" ? { type, final_message: value } : { type, message: value }); }
    catch { /* The coordinator can close before a terminal reply can be sent. */ }
    stop("Task finished.");
  }
  const task = {
    signal: abort.signal,
    observedContext: observed.context,
    modelStarted: observed.modelStarted,
    modelEnded: observed.modelEnded,
    toolObserved: observed.tool,
    turnLimit() { exhausted = true; },
    request(fields) {
      if (abort.signal.aborted) return Promise.reject(abort.signal.reason);
      if (pending.size >= 8) return Promise.reject(new Error("Wait for a task request to finish first."));
      const id = String(++next);
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try { send({ ...fields, id }); }
        catch (error) { pending.delete(id); reject(error); }
      });
    },
    usage(model, result) {
      if (terminal) return;
      const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : undefined;
      const input = count(result.prompt_tokens), output = count(result.completion_tokens);
      const cached = count(result.prompt_tokens_details?.cached_tokens ?? result.cache_read_input_tokens);
      observed.usage({ input, output, cached });
      send({ type: "usage", model: wireText(model, "Model name"), input_tokens: input, output_tokens: output, cache_read_tokens: cached });
    },
  };

  socket.on("message", (bytes, binary) => {
    if (terminal) return;
    let message;
    try {
      if (binary) throw new Error("JSON frames must be text.");
      message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch { finish("error", "Invalid evaluator frame."); return; }
    if (message?.type === "cancel") {
      finish("done", "The evaluator ended the task. Any completed files were left in place.", "cancelled");
      return;
    }
    if (message?.type === "result") {
      const pair = pending.get(message.id);
      if (pair) { pending.delete(message.id); pair.resolve(message); }
      return;
    }
    if (!selected && message?.type === "task" && message.protocol === 1 && typeof message.workdir === "string" && typeof message.instruction === "string") {
      selected = message;
      const seconds = message.limits?.agent_timeout_sec;
      if (Number.isFinite(seconds) && seconds > 0) timer = setTimeout(
        () => finish("done", "The task time budget ended. Any completed files were left in place.", "time_budget"), Math.max(100, seconds * 1000 - 750));
      Promise.resolve().then(() => run(task, message)).then(
        (summary) => finish("done", String(summary ?? "No completion summary was returned.")),
        (error) => {
          if (error instanceof TaskCancelled || abort.signal.aborted) return;
          const provider = error instanceof ModelCallFailed;
          finish("error", provider ? error.message : "Harness error. See the evaluator's request outcomes.", provider ? "model_error" : "harness_error");
        },
      );
      return;
    }
    finish("error", "Expected one protocol v1 task and its request outcomes.");
  });
  socket.on("close", () => { terminal = true; stop("The evaluator disconnected."); });
  socket.on("error", () => { terminal = true; stop("The evaluator connection failed."); });
}

export class ModelCallFailed extends Error {}
