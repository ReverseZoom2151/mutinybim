// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { collectRunDiagnostics } from "./run-diagnostics.mjs";

const finite = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
const token = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const round = (n) => Math.round(n * 1_000_000) / 1_000_000;
const kinds = new Map([
  ["harness", "harness failure"], ["not started", "harness not started"], ["not run", "not run"],
  ["evaluator", "evaluator fault"], ["harbor failed", "evaluator fault"], ["no trial", "evaluator fault"],
  ["grader failed", "grader unavailable"], ["checks failed", "grader did not complete"],
  ["no reward", "reward missing"], ["task error", "task configuration fault"],
]);

function safeRun(result) {
  if (!result || typeof result.model !== "string" || typeof result.judge_model !== "string" || !Array.isArray(result.tasks) || result.tasks.length < 1) {
    throw new Error("Choose an official PLE results.json from each arm.");
  }
  if (result.artifacts || !result.tasks_repo || !/^[a-f0-9]{40}$/u.test(result.tasks_revision ?? "")) throw new Error("Use live trials on an exact recorded development dataset revision, not regraded artifacts or an unidentified source.");
  const rows = new Map();
  for (const row of result.tasks) {
    if (!/^[a-z0-9][a-z0-9_-]{0,100}$/u.test(row.id ?? "") || rows.has(row.id)) throw new Error("Result tasks need distinct development IDs.");
    const score = finite(row.score);
    if (score === null || score > 1 || typeof row.measured !== "boolean") throw new Error(`Result ${row.id} has no valid official score or measurement flag.`);
    rows.set(row.id, row);
  }
  return rows;
}

export function ratesFor(candidate, model) {
  if (candidate == null) return null;
  if (candidate.model !== model || candidate.currency !== "USD" || typeof candidate.rateDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(candidate.rateDate)
    || ![candidate.inputPerMillion, candidate.outputPerMillion].every((v) => finite(v) !== null)
    || (candidate.cacheReadPerMillion !== undefined && finite(candidate.cacheReadPerMillion) === null)) {
    throw new Error("Provide a dated USD rate card for this exact model, or omit it and leave cost unknown.");
  }
  return { model, currency: "USD", rateDate: candidate.rateDate, inputPerMillion: candidate.inputPerMillion,
    outputPerMillion: candidate.outputPerMillion, cacheReadPerMillion: candidate.cacheReadPerMillion ?? null };
}

function summarize(row, price, recorded = { state: "not_reported" }) {
  let diagnostics = recorded;
  const official = {
    input: token(row.tokens?.input_tokens ?? row.tokens?.input), output: token(row.tokens?.output_tokens ?? row.tokens?.output),
    cached: token(row.tokens?.cache_read_tokens ?? row.tokens?.cache),
  };
  const measuredUsage = (key) => diagnostics.state === "captured" && diagnostics.model.completed > 0 &&
    diagnostics.usage[key].reported === diagnostics.model.completed ? diagnostics.usage[key].tokens : null;
  if (Object.entries(official).some(([key, value]) => value !== null && measuredUsage(key) !== null && value !== measuredUsage(key))) {
    diagnostics = { state: "usage_mismatch" };
  }
  const tokens = Object.fromEntries(Object.entries(official).map(([key, value]) => [key, value ?? measuredUsage(key)]));
  const tokenSources = Object.fromEntries(Object.entries(official).map(([key, value]) => [
    key, value !== null ? "official_summary" : tokens[key] !== null ? "adapter_usage" : "not_reported",
  ]));
  const { input, output, cached } = tokens;
  const missingCalls = diagnostics.state === "captured" && diagnostics.model.started !== diagnostics.model.completed;
  const cost = !missingCalls && price && input !== null && output !== null && cached !== null && cached <= input && (cached === 0 || price.cacheReadPerMillion !== null)
    ? finite(round(((input - cached) * price.inputPerMillion + cached * (price.cacheReadPerMillion ?? 0) + output * price.outputPerMillion) / 1_000_000))
    : null;
  const verification = diagnostics.state === "captured" ? ["task_verify_artifact", "task_replay_generator"]
    .map((key) => diagnostics.tools[key]).filter(Boolean) : null;
  return {
    score: row.score, measured: row.measured, seconds: finite(row.seconds), tokens, tokenSources, modelCostUsd: cost,
    modelCostStatus: missingCalls ? "incomplete_model_calls" : cost !== null ? "estimate_for_reported_tokens" : !price ? "rate_card_missing" : "usage_or_rate_unknown",
    outcome: kinds.get(row.kind) ?? (row.measured ? "graded" : "unmeasured, cause not classified"),
    // The aggregate score does not identify a hard gate, feasibility or separate rubric requirements.
    hardCheck: "not reported by the summary",
    diagnostics,
    artifactSelfChecks: verification && {
      passed: verification.reduce((sum, item) => sum + item.ok, 0),
      failed: verification.reduce((sum, item) => sum + item.verification_failed + item.tool_error, 0),
      unavailable: verification.reduce((sum, item) => sum + item.unsupported_artifact, 0),
    },
  };
}

/** Summarize only structured result metadata; no prompt, evaluator logs, project files or paths are consumed or copied. */
export function compareRuns(baseline, treatment, rateCard, observations = {}) {
  const a = safeRun(baseline), b = safeRun(treatment);
  if (baseline.model !== treatment.model || baseline.judge_model !== treatment.judge_model) throw new Error("Compare results with the same model and judge.");
  if (baseline.tasks_repo !== treatment.tasks_repo || baseline.tasks_revision !== treatment.tasks_revision) throw new Error("Compare results using the same pinned task dataset.");
  if (a.size !== b.size || [...a.keys()].some((id) => !b.has(id))) throw new Error("Compare exact paired task selections.");
  const price = ratesFor(rateCard, baseline.model);
  const rows = [...a.keys()].sort().map((id) => {
    const baseline = summarize(a.get(id), price, observations.baseline?.get(id)),
      mutiny = summarize(b.get(id), price, observations.mutiny?.get(id));
    const left = baseline.diagnostics.context, right = mutiny.diagnostics.context;
    const differing = left && right ? Object.keys(left).filter((key) => left[key] !== right[key]) : [];
    return { task: id, baseline, mutiny, delta: baseline.measured && mutiny.measured ? round(mutiny.score - baseline.score) : null,
      startingContext: !left || !right ? { status: "not_reported" } : { status: differing.length ? "different" : "matched", differing } };
  });
  const measured = rows.filter(({ delta }) => delta !== null);
  const resources = (arm) => {
    const measuredCosts = rows.map((row) => row[arm].modelCostUsd).filter((value) => value !== null);
    const knownTimes = rows.map((row) => row[arm].seconds).filter((value) => value !== null);
    return {
      tasksWithCostEstimate: measuredCosts.length, tasksWithAgentTime: knownTimes.length,
      knownModelCostSubtotalUsd: measuredCosts.length ? finite(round(measuredCosts.reduce((a, b) => a + b, 0))) : null,
      completeModelCostUsd: measuredCosts.length === rows.length ? finite(round(measuredCosts.reduce((a, b) => a + b, 0))) : null,
      totalAgentSeconds: knownTimes.length === rows.length ? finite(round(knownTimes.reduce((a, b) => a + b, 0))) : null,
    };
  };
  return {
    schema: "mutiny-ple-pairs/v1", model: baseline.model, judge: baseline.judge_model,
    dataset: { repo: baseline.tasks_repo, revision: baseline.tasks_revision },
    rateCard: price, matchedTotal: rows.length, measuredPairs: measured.length,
    pairedMeanDelta: measured.length ? round(measured.reduce((sum, { delta }) => sum + delta, 0) / measured.length) : null,
    complete: measured.length === rows.length,
    resources: { scope: "Agent usage, not judge or infrastructure charges", baseline: resources("baseline"), mutiny: resources("mutiny") },
    rows,
  };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , baseline, treatment, price] = process.argv;
  if (!baseline || !treatment || process.argv.length > 5) throw new Error("Usage: node tools/ple-adapter/compare-runs.mjs <baseline/results.json> <mutiny/results.json> [usd-rates.json]");
  const a = await readFile(baseline), b = await readFile(treatment), rate = price ? JSON.parse(await readFile(price, "utf8")) : undefined;
  const first = JSON.parse(a), second = JSON.parse(b);
  const [aDiagnostics, bDiagnostics] = await Promise.all([collectRunDiagnostics(baseline, first), collectRunDiagnostics(treatment, second)]);
  const report = compareRuns(first, second, rate, { baseline: aDiagnostics, mutiny: bDiagnostics });
  const sha = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
  process.stdout.write(`${JSON.stringify({ ...report, sourceDigests: { baseline: sha(a), mutiny: sha(b) } }, null, 2)}\n`);
}
