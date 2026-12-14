import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseRequestSet } from "./plan";
import { effectiveAttribution } from "./attribution";
import { controlGate, controlKindOf } from "./controls";
import { PASS_K_SCHEMA, passK, passKLines, requiredCheckIds, requiredComplete, requiredCoverage, type PassK, type RequiredCoverage } from "./reps";
import { CHECKS_SCHEMA, counts, evaluateRun, noopGateProblems, referenceGateProblems, verdictOf, type CallFact, type RunChecks } from "./check";
import type { RunSummary } from "./run-one";

/**
 * `check <run-id>`: the drafted checks of each run in a run folder,
 * evaluated by check.ts, written to `checks.json` next to each run's
 * summary. Diagnostic only: it changes no summary and scores nothing.
 */

type Event = Record<string, unknown>;

function readEvents(file: string): Event[] {
  if (!existsSync(file)) return [];
  const out: Event[] = [];
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as Event);
    } catch {
      // A torn last line in an interrupted trace.
    }
  }
  return out;
}

/** Every tool call with its arguments and its answer, in order. */
export function callFacts(events: readonly Event[]): CallFact[] {
  const starts = new Map<string, number>();
  const calls: CallFact[] = [];
  events.forEach((event, order) => {
    const id = String(event.call_id);
    if (event.type === "tool_call_start") {
      starts.set(id, calls.length);
      calls.push({ seq: Number(event.seq), name: String(event.name), arguments: event.arguments ?? {}, status: null, result: null, start_order: order });
    } else if (event.type === "tool_call_end") {
      const index = starts.get(id);
      const start = index === undefined ? undefined : calls[index];
      if (start && index !== undefined) {
        starts.delete(id);
        calls[index] = { ...start, status: typeof event.status === "string" ? event.status : null, result: event.result ?? null, is_error: event.is_error === true, end_order: order };
      }
    }
  });
  return calls;
}

function readJson(file: string): unknown {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;
}

export interface CheckRunOptions {
  /** A request set whose lines replace the ones the runs were started with, by id; ids it lacks keep the trace's line. */
  readonly requests: readonly Record<string, unknown>[] | null;
  readonly requestsLabel: string | null;
  /** The replacement set's sha256, saved in each `checks.json` whose checks came from it. */
  readonly requestsSha256?: string | null;
}

/** A run's checks with how they cover the checks its request required when it started. */
export type CheckedRun = RunChecks & { readonly required?: RequiredCoverage };

/**
 * The ids a run must answer: the ones saved in its trace when it started, else (a trace from before they
 * were saved) the ones its trace's own request line declares. Never the replacement set's: a set that
 * drops a check can't make a run complete.
 */
function requiredOf(start: Record<string, unknown> | undefined, fromTrace: Record<string, unknown> | null, request: Record<string, unknown>): string[] {
  const saved = start?.required_checks;
  if (Array.isArray(saved) && saved.every((id) => typeof id === "string")) return saved;
  return requiredCheckIds(fromTrace ?? request);
}

/** Checks one run folder. Pure apart from reading the run's files. */
export function checkRun(runDir: string, requestDir: string, options: CheckRunOptions): CheckedRun | null {
  const summaryFile = path.join(requestDir, "summary.json");
  if (!existsSync(summaryFile)) return null;
  const summary = JSON.parse(readFileSync(summaryFile, "utf8")) as RunSummary;
  const events = readEvents(path.join(requestDir, "trace.jsonl"));
  const start = events.find((e) => e.type === "run_start");
  const fromTrace = (start?.request ?? null) as Record<string, unknown> | null;
  const fromSet = options.requests?.find((r) => r.id === summary.request_id) ?? null;
  const request = fromSet ?? fromTrace ?? {};
  const model = String(request.model ?? summary.request.model);
  const setup = request.setup_script ?? summary.request.setup_script;
  const baseFile = path.join(runDir, "_models", `${setup ? `${model}+setup-${summary.request_id}` : model}.model.json`);
  const items = evaluateRun({
    request,
    base: readJson(baseFile) as never,
    after: readJson(path.join(requestDir, "model-after.json")) as never,
    diff: summary.model.diff,
    calls: callFacts(events),
    reply: summary.reply.text,
  });
  return {
    schema: CHECKS_SCHEMA,
    run_id: summary.run_id,
    request_id: summary.request_id,
    rep: summary.rep,
    checks_from: fromSet ? (options.requestsLabel ?? "request set") : "trace",
    ...(fromSet && options.requestsSha256 ? { checks_from_sha256: options.requestsSha256 } : {}),
    attribution: effectiveAttribution(summary, events).attribution,
    verdict: verdictOf(items),
    counts: counts(items),
    items,
    required: requiredCoverage(requiredOf(start, fromTrace, request), items),
  };
}

/** Checks every run in a run folder and writes each `checks.json`. */
export function checkRunFolder(runDir: string, options: CheckRunOptions): CheckedRun[] {
  const results: CheckedRun[] = [];
  for (const entry of readdirSync(runDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name.startsWith("_")) continue;
    for (const rep of readdirSync(path.join(runDir, entry.name)).sort((a, b) => Number(a) - Number(b))) {
      const dir = path.join(runDir, entry.name, rep);
      const result = checkRun(runDir, dir, options);
      if (!result) continue;
      writeFileSync(path.join(dir, "checks.json"), `${JSON.stringify(result, null, 2)}\n`);
      results.push(result);
    }
  }
  return results;
}

/** Passes out of k per request and per family (the request's task). */
export function passKOf(results: readonly CheckedRun[], requests: ReadonlyMap<string, Record<string, unknown>>, planned?: Readonly<Record<string, number>>): PassK {
  return passK(results, (id) => String(requests.get(id)?.task ?? "unknown"), planned);
}

export { PASS_K_SCHEMA };

/** The lines `check` prints: one per run, then the totals and, for a built-in agent, its gate. */
export function checkReport(results: readonly CheckedRun[], agent: { readonly name: string; readonly builtin: boolean }, requests: ReadonlyMap<string, Record<string, unknown>>, planned?: Readonly<Record<string, number>>): { readonly lines: string[]; readonly gateProblems: string[] } {
  const lines = results.map((r) => {
    const reasons = r.items.filter((i) => i.status === "fail").map((i) => `${i.id}: ${i.reason}`);
    const open = r.required && !requiredComplete(r) ? [...r.required.unchecked.map((id) => `${id} unchecked`), ...r.required.missing.map((id) => `${id} missing`)] : [];
    const incomplete = open.length ? `\tincomplete, a required check was not checked: ${open.join(", ").slice(0, 300)}` : "";
    return `${r.request_id}/${r.rep}\t${r.verdict.toUpperCase()}\t${r.counts.pass} pass, ${r.counts.fail} fail, ${r.counts.unchecked} unchecked${r.attribution !== "agent" ? `\t[${r.attribution}]` : ""}${incomplete}${reasons.length ? `\t${reasons.join(" | ").slice(0, 400)}` : ""}`;
  });
  const by = (v: string) => results.filter((r) => r.verdict === v).length;
  const items = results.flatMap((r) => r.items);
  lines.push(...passKLines(passKOf(results, requests, planned)));
  lines.push(`${results.length} runs: ${by("pass")} pass, ${by("fail")} fail, ${by("unchecked")} with nothing checkable. ${items.length} checks: ${items.filter((i) => i.status === "pass").length} pass, ${items.filter((i) => i.status === "fail").length} fail, ${items.filter((i) => i.status === "unchecked").length} unchecked. Diagnostic only: no score.`);
  let gateProblems: string[] = [];
  if (agent.builtin && agent.name.startsWith("reference")) gateProblems = referenceGateProblems(results);
  else if (agent.builtin && agent.name === "noop") gateProblems = noopGateProblems(results, requests);
  const control = agent.builtin ? controlKindOf(agent.name) : null;
  if (control) {
    const judged = results.filter((r) => r.attribution === "agent" && r.verdict !== "unchecked");
    gateProblems = controlGate(control, judged).passes.map((p) => `${p.request_id}/${p.rep}: the ${control} control passed (${p.passed.join(", ")}), and it must fail`);
    const expected = planned ? Object.values(planned).reduce((a, b) => a + b, 0) : results.length;
    if (judged.length < expected || judged.length === 0) gateProblems.push(`${expected - judged.length} controls not verified. A missing, faulted or unchecked control does not prove rejection.`);
    lines.push(...gateProblems.map((p) => `GATE ${p}`));
    lines.push(`Gate for the ${agent.name} control (every request it targets must fail): ${gateProblems.length === 0 ? "holds" : `${gateProblems.length} problems`}.`);
  }
  if (agent.builtin && (agent.name.startsWith("reference") || agent.name === "noop")) {
    lines.push(...gateProblems.map((p) => `GATE ${p}`));
    lines.push(`Gate for the ${agent.name} agent (${agent.name === "noop" ? "every request whose do_nothing_passes is false must fail" : "every check that could be read must pass; checks on the reply's wording don't apply, its reply is the script's raw report"}): ${gateProblems.length === 0 ? "holds" : `${gateProblems.length} problems`}.`);
  }
  return { lines, gateProblems };
}

/** One request set a score was checked against: where it is, its hash and its size. */
export interface ScoreSource {
  /** The set's path in the repository, or the label of a set kept outside it. */
  readonly name: string;
  /** Null when the run's manifest didn't record it: never assumed. */
  readonly sha256: string | null;
  readonly count: number | null;
}

/**
 * What a score was checked against: the bank the runs were started with (the
 * manifest's request set) and the overlay given to `check --requests`, whose
 * lines replace the bank's by id. Both hashes go in every score, so a score
 * made with a repaired overlay stays apart from one made with the bank alone.
 */
export interface ScoreSources {
  readonly bank: ScoreSource;
  /** Null when no overlay was given: the checks are the bank's lines saved in each trace. */
  readonly overlay: (ScoreSource & { readonly replaced: number }) | null;
}

function sha256Of(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** The score's sources from the manifest's request set and the overlay's lines; `replaced` counts the requests of these runs it replaced. */
export function scoreSources(
  bank: { readonly file?: string | null; readonly label?: string; readonly sha256?: string; readonly count?: number } | undefined,
  overlay: { readonly name: string; readonly sha256: string; readonly ids: readonly string[] } | null,
  results: readonly CheckedRun[],
): ScoreSources {
  const ids = new Set(overlay?.ids ?? []);
  return {
    bank: {
      name: bank?.file ?? bank?.label ?? "request set not recorded in the manifest",
      sha256: typeof bank?.sha256 === "string" ? bank.sha256 : null,
      count: typeof bank?.count === "number" ? bank.count : null,
    },
    overlay: overlay
      ? { name: overlay.name, sha256: overlay.sha256, count: overlay.ids.length, replaced: new Set(results.filter((r) => ids.has(r.request_id)).map((r) => r.request_id)).size }
      : null,
  };
}

const short = (sha: string | null) => (sha ? sha.slice(0, 12) : "hash not recorded");

/** The line `check` prints first: what the score was checked against. */
export function scoreSourcesLine(s: ScoreSources): string {
  const size = (n: number | null) => (n === null ? "" : `, ${n} requests`);
  const bank = `bank ${s.bank.name} (sha256 ${short(s.bank.sha256)}${size(s.bank.count)})`;
  const overlay = s.overlay
    ? `overlay ${s.overlay.name} (sha256 ${short(s.overlay.sha256)}, ${s.overlay.count} requests, ${s.overlay.replaced} of them in these runs)`
    : "no overlay";
  return `Checked against ${bank} and ${overlay}.`;
}

/**
 * `check <run-id>` after its sealed-set guard: checks every run (with the
 * overlay's lines when one is given), writes each `checks.json` and
 * `pass_k.json` with both hashes, and returns the lines to print, the
 * sources first.
 */
export function scoreRunFolder(
  dir: string,
  manifest: { readonly agent_name: string; readonly agent_builtin: boolean; readonly request_set?: Parameters<typeof scoreSources>[0]; readonly request_set_sha256?: string; readonly planned_reps?: Record<string, number> },
  overlay: { readonly text: string | Buffer; readonly name: string } | null,
): { readonly lines: string[]; readonly gateProblems: string[]; readonly sources: ScoreSources } {
  // The runner records the same bank in its resume identity and request set.
  // Reject inconsistent provenance before replacing any existing checks.
  const recorded = manifest.request_set?.sha256;
  const identity = manifest.request_set_sha256;
  for (const hash of [recorded, identity]) {
    if (hash != null && (typeof hash !== "string" || !/^[0-9a-f]{64}$/i.test(hash))) {
      throw new Error("Invalid bank hash in manifest.json. Restore the original manifest before grading.");
    }
  }
  if (recorded && identity && recorded.toLowerCase() !== identity.toLowerCase()) {
    throw new Error("The bank hashes in manifest.json disagree. Restore the original manifest before grading.");
  }
  const bank = { ...manifest.request_set, sha256: recorded ?? identity };
  const set = overlay ? parseRequestSet(overlay.text.toString()) : null;
  const sha = overlay ? sha256Of(overlay.text) : null;
  const results = checkRunFolder(dir, { requests: set, requestsLabel: overlay?.name ?? null, requestsSha256: sha });
  const lines = new Map<string, Record<string, unknown>>();
  for (const r of results) {
    const trace = path.join(dir, r.request_id, String(r.rep), "trace.jsonl");
    const first = readFileSync(trace, "utf8").split("\n")[0] ?? "{}";
    lines.set(r.request_id, set?.find((x) => x.id === r.request_id) ?? ((JSON.parse(first) as { request?: Record<string, unknown> }).request ?? {}));
  }
  const sources = scoreSources(bank, overlay && sha ? { name: overlay.name, sha256: sha, ids: (set ?? []).map((x) => String(x.id)) } : null, results);
  const report = checkReport(results, { name: manifest.agent_name, builtin: manifest.agent_builtin }, lines, manifest.planned_reps);
  writeFileSync(path.join(dir, "pass_k.json"), `${JSON.stringify({ ...passKOf(results, lines, manifest.planned_reps), sources }, null, 2)}\n`);
  return { lines: [scoreSourcesLine(sources), ...report.lines], gateProblems: report.gateProblems, sources };
}
