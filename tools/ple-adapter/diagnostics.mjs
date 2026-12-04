// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
// Only allowlisted counters. No task names, file paths, arguments, excerpts or errors.
export const MARKER = "mutiny-ple-diagnostics/1 ";
const outcomes = ["ok", "tool_error", "unsupported_artifact", "verification_failed"];
const endings = ["completed", "model_error", "harness_error", "cancelled", "time_budget", "turn_limit"];
const operations = [
  "task_command", "task_read_text", "task_write_text", "task_service", "task_inventory",
  "task_source_evidence", "task_review_revisions", "task_verify_artifact", "task_replay_generator",
  "mutiny_new", "mutiny_open", "mutiny_edit", "mutiny_inspect", "mutiny_export", "mutiny_publish", "unknown",
];
const metrics = ["input", "output", "cached"];
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const freshUsage = () => Object.fromEntries(metrics.map((key) => [key, { reported: 0, tokens: 0 }]));
const freshOperation = () => ({ ...Object.fromEntries(outcomes.map((key) => [key, 0])), elapsedMs: 0 });

export class ObservedToolFailure extends Error {
  constructor(message, category) {
    super(message);
    this.category = outcomes.includes(category) && category !== "ok" ? category : "tool_error";
  }
}

export function operationOutcome(name, result, error) {
  if (error instanceof ObservedToolFailure) return error.category;
  if (error) return "tool_error";
  if (result?.ifc?.available === false || result?.ifc?.checks?.some((check) => check.available === false) || result?.readback?.available === false ||
      (name === "task_source_evidence" && result?.locator && result?.read?.status === "unsupported")) {
    return "unsupported_artifact";
  }
  if (result?.ok === false || result?.truncated || (typeof result?.exit_code === "number" && result.exit_code !== 0) ||
      (name === "task_service" && Number.isInteger(result?.status) && result.status >= 400)) {
    return name === "task_verify_artifact" || name === "task_replay_generator" ? "verification_failed" : "tool_error";
  }
  return "ok";
}

export function makeCounters() {
  const model = { started: 0, completed: 0, failed: 0 };
  const usage = freshUsage();
  const tools = new Map();
  let context;
  return {
    context(value) { context ??= value; },
    modelStarted() { model.started += 1; },
    modelEnded(ok) { model[ok ? "completed" : "failed"] += 1; },
    usage(input) {
      for (const key of metrics) {
        const n = input[key];
        if (!count(n) || !count(usage[key].tokens + n)) continue;
        usage[key].reported += 1;
        usage[key].tokens += n;
      }
    },
    tool(name, outcome, elapsedMs) {
      const key = operations.includes(name) ? name : "unknown";
      if (!tools.has(key)) tools.set(key, freshOperation());
      const record = tools.get(key);
      record[outcomes.includes(outcome) ? outcome : "tool_error"] += 1;
      if (Number.isFinite(elapsedMs) && elapsedMs >= 0) record.elapsedMs += Math.round(elapsedMs);
    },
    line(ending) {
      return MARKER + JSON.stringify({
        ending: endings.includes(ending) ? ending : "harness_error", model, usage,
        tools: Object.fromEntries([...tools].sort(([a], [b]) => a.localeCompare(b))),
        ...(context ? { context } : {}),
      });
    },
  };
}

export function contextReceipts(messages, commonTools, message, maxTurns) {
  const hash = (value) => "sha256:" + createHash("sha256").update(JSON.stringify(value)).digest("hex");
  const { workdir } = message;
  const limits = message.limits ?? {};
  return {
    initialMessages: hash(messages), commonTools: hash(commonTools), workspace: hash(workdir),
    limits: hash([limits.agent_timeout_sec ?? null, limits.exec_timeout_sec ?? null, limits.max_output_bytes ?? null, limits.max_file_bytes ?? null, maxTurns]),
  };
}

const shape = (value, keys) => value && typeof value === "object" && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const counts = (value, keys) => shape(value, keys) && keys.every((key) => count(value[key]));
const isHash = (value) => typeof value === "string" && /^sha256:[a-f0-9]{64}$/u.test(value);

/** The official Harbor console prefixes captured frames with exactly `harness: `. */
export function parseDiagnostics(text) {
  const lines = text.split(/\r?\n/u).filter((line) => line.startsWith("harness: " + MARKER));
  if (!lines.length) return { state: "not_reported" };
  if (lines.length !== 1 || lines[0].length > 4096) return { state: "invalid" };
  let value;
  try { value = JSON.parse(lines[0].slice(("harness: " + MARKER).length)); }
  catch { return { state: "invalid" }; }
  const keys = ["initialMessages", "commonTools", "workspace", "limits"];
  const hasContext = value && Object.hasOwn(value, "context");
  if (!shape(value, ["ending", "model", "usage", "tools", ...(hasContext ? ["context"] : [])]) ||
      (hasContext && (!shape(value.context, keys) || keys.some((key) => !isHash(value.context[key])))) || !endings.includes(value.ending) ||
      !counts(value.model, ["started", "completed", "failed"]) ||
      value.model.completed + value.model.failed > value.model.started ||
      !shape(value.usage, metrics) || metrics.some((key) =>
        !counts(value.usage[key], ["reported", "tokens"]) ||
        value.usage[key].reported > value.model.completed ||
        (!value.usage[key].reported && value.usage[key].tokens !== 0)) ||
      !value.tools || typeof value.tools !== "object" || Array.isArray(value.tools) ||
      Object.entries(value.tools).some(([key, stat]) => !operations.includes(key) || !counts(stat, [...outcomes, "elapsedMs"]))) {
    return { state: "invalid" };
  }
  return { state: "captured", ...value };
}
