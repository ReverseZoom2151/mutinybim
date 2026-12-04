// SPDX-License-Identifier: Apache-2.0
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { effectiveAttribution, SCRIPT_TOOLS } from "./attribution";
import { checkRun, readEvents } from "./check-run";
import { validFolderName } from "./plan";
import { digestFile, sha256Bytes, sha256Value, validFixtureKey, type AttemptEvidence, type RunEvidence } from "./run-evidence";
import { sourceRecovery } from "./source-recovery";
import type { RunSummary } from "./run-one";
import type { TraceEvent } from "./wire";

type Fault = { readonly kind: "environment" | "harness" | "product_runtime" | "unclassified_runtime";
  readonly source: string; readonly tool?: string; readonly seq?: number };
type Disposition = "pass" | "fail" | "unchecked" | "incomplete" | "excluded";
interface Trial {
  readonly rep: number;
  readonly status: Disposition;
  readonly reason?: string;
  readonly verdict?: "pass" | "fail" | "unchecked";
  readonly timed_out?: boolean;
  readonly fault?: Fault;
  readonly observed_agent_model?: string | null;
  readonly evidence_sha256?: string;
  readonly checks_sha256?: string;
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

/** Match precise boundaries. Normal refusal, script errors, caps, and ambiguous tool failures aren't product faults. */
export function diagnoseRuntime(summary: Pick<RunSummary, "attribution" | "environment" | "harness_fault">, events: readonly TraceEvent[]): Fault | undefined {
  if (effectiveAttribution(summary, events).attribution === "environment") {
    return { kind: "environment", source: summary.environment?.source ?? "script_runner_start" };
  }
  if (summary.attribution === "harness_fault") {
    if (summary.harness_fault?.stage === "runner_health" && /before it was ready|the script runner didn't start|the script machine didn't start/i.test(summary.harness_fault.message)) {
      return { kind: "environment", source: "script_runner_health" };
    }
    return { kind: "harness", source: summary.harness_fault?.stage ?? "unknown_harness_stage" };
  }
  let unresolved: Fault | undefined;
  for (const event of events) {
    if (event.type !== "tool_call_end" || typeof event.name !== "string" || !SCRIPT_TOOLS.includes(event.name) ||
        typeof event.seq !== "number" || event.result === null || typeof event.result !== "object") continue;
    const body = event.result as { code?: unknown; status?: unknown; message?: unknown; not_run?: unknown };
    if (body.code !== "runner_error" || body.status !== "stopped" || typeof body.message !== "string" || body.not_run === true) continue;
    if (/the script process printed something that isn't a result|the script runner's answer isn't a run result/i.test(body.message)) {
      return { kind: "product_runtime", source: "runner_result_protocol", tool: event.name, seq: event.seq };
    }
    unresolved ??= { kind: "unclassified_runtime", source: "unattributed_runner_error", tool: event.name, seq: event.seq };
  }
  return unresolved;
}

const exact = (file: string, digest: string | null) => digest === null ? !existsSync(file) : existsSync(file) && digestFile(file) === digest;

/** Re-open the immutable attempt and rerun the original deterministic checks. No report text or model bytes are copied into this output. */
function trial(runDir: string, id: string, rep: number, runId: string, manifest: RunEvidence, checkerMatches: boolean): Trial {
  const dir = path.join(runDir, id, String(rep));
  const summaryFile = path.join(dir, "summary.json");
  const proofFile = path.join(dir, "attempt-pins.json");
  const incomplete = (reason: string): Trial => ({ rep, status: "incomplete", reason });
  if (!existsSync(summaryFile)) return incomplete("planned_attempt_missing_or_interrupted");
  if (!existsSync(proofFile)) return incomplete("attempt_unpinned");
  try {
    const proof = readJson<AttemptEvidence>(proofFile);
    if (proof.schema !== "mutinybench.attempt-pins/1" || proof.identity_sha256 !== manifest.identity_sha256 ||
        sha256Value(proof.case) !== sha256Value(manifest.cases[id])) return incomplete("different_run_or_case_pin");
    const { fixture_key: fixtureKey, reference_source_sha256: referenceHash, setup_source_sha256: setupHash } = proof.case;
    if (!validFixtureKey(fixtureKey) || (proof.fixture_sha256 !== null &&
        (!Object.hasOwn(manifest.fixtures, fixtureKey) || manifest.fixtures[fixtureKey] !== proof.fixture_sha256 ||
         !exact(path.join(runDir, "_models", `${fixtureKey}.model.json`), proof.fixture_sha256)))) return incomplete("fixture_mismatch");
    if (referenceHash !== null && !exact(path.join(runDir, "_models", `reference-${id}.ts`), referenceHash)) return incomplete("reference_mismatch");
    if (setupHash !== null && !exact(path.join(runDir, "_models", `setup-${id}.ts`), setupHash)) return incomplete("setup_source_mismatch");
    const trace = path.join(dir, "trace.jsonl");
    if (!exact(summaryFile, proof.summary_sha256) || !exact(trace, proof.trace_sha256) ||
        !exact(path.join(dir, "agent-io", "prompt.txt"), proof.prompt_sha256) ||
        !exact(path.join(dir, "model-after.json"), proof.model_after_sha256)) return incomplete("attempt_bytes_mismatch");
    const summary = readJson<RunSummary>(summaryFile);
    const events = readEvents(trace);
    if (summary.run_id !== runId || summary.request_id !== id || summary.rep !== rep ||
        events[0]?.type !== "run_start" || sha256Value(events[0].request) !== proof.case.request_sha256 ||
        events.at(-1)?.type !== "run_end") return incomplete("attempt_link_mismatch");
    const sourceCase = sourceRecovery((events[0].request as { readonly source_recovery?: unknown }).source_recovery);
    if (sourceCase?.type === "superseded_drawing" &&
        (!exact(path.join(runDir, "_models", `drawing-${id}-R01.dxf`), sourceCase.priorSha256) ||
         !exact(path.join(runDir, "_models", `drawing-${id}-R02.dxf`), sourceCase.currentSha256))) return incomplete("native_drawing_source_mismatch");
    const nativeHash = manifest.native_import_receipts?.[id];
    if (sourceCase?.type === "partial_ifc" && nativeHash === undefined) return incomplete("native_import_receipt_missing");
    if (nativeHash !== undefined) {
      const file = path.join(runDir, "_models", `import-${id}.json`);
      const receipt = events.find((e) => e.type === "benchmark_import_receipt")?.proof;
      if (!exact(file, nativeHash)) return incomplete("native_import_receipt_mismatch");
      const archived = readJson<{ source_sha256: string }>(file);
      if (sha256Value(archived) !== sha256Value(receipt) ||
          !exact(path.join(runDir, "_models", `import-${id}.ifc`), archived.source_sha256)) return incomplete("native_import_source_mismatch");
    }
    const fault = diagnoseRuntime(summary, events);
    const reported = summary.usage?.model ?? null;
    const declared = manifest.pins.agent_model;
    const modelMatch = declared === "not_applicable" || (declared !== null && typeof declared === "object" && declared.declared === reported);
    const meta = { evidence_sha256: digestFile(proofFile), observed_agent_model: reported, timed_out: summary.flags.timed_out, ...(fault ? { fault } : {}) };
    if (fault?.kind === "environment" || fault?.kind === "harness") return { rep, status: "excluded", reason: "host_or_provider_fault", ...meta };
    if (!proof.fixture_sha256 || !proof.prompt_sha256 || !proof.model_after_sha256) return { ...incomplete("required_capture_missing"), ...meta };
    if (!modelMatch) return { ...incomplete("agent_model_not_reported_as_declared"), ...meta };
    if (manifest.pins.source_status !== "clean") return { ...incomplete("runtime_source_unverified"), ...meta };
    if (!checkerMatches) return { ...incomplete("checker_runtime_does_not_match_run"), ...meta };
    const result = checkRun(runDir, dir, { requests: null, requestsLabel: null });
    if (!result) return { ...incomplete("checker_could_not_read"), ...meta };
    const checked = { ...meta, verdict: result.verdict, checks_sha256: sha256Value({ verdict: result.verdict, counts: result.counts, items: result.items }) };
    // A real pass after a transient fault is useful. A prevented or incomplete task is not an agent failure.
    if (fault && result.verdict !== "pass") return { rep, status: "excluded", reason: "returned_runtime_fault", ...checked };
    if (result.verdict === "pass" && result.counts.unchecked > 0) return { rep, status: "unchecked", reason: "some_original_checks_were_unread", ...checked };
    return { rep, status: result.verdict, ...checked };
  } catch {
    return incomplete("evidence_or_checker_unreadable");
  }
}

export function reproducibilityReport(runDir: string, checker: { readonly runtime_sha256: string; readonly lockfile_sha256: string }) {
  const manifest = readJson<{ run_id: string; server_instructions: string; reproducibility?: RunEvidence }>(path.join(runDir, "manifest.json"));
  const proof = manifest.reproducibility;
  if (!proof) throw new Error("This run predates exact pins. Read its ordinary checks or start a new pinned run.");
  if (proof.schema !== "mutinybench.run-pins/1" || proof.identity_sha256 !== sha256Value(proof.pins) ||
      sha256Bytes(manifest.server_instructions) !== proof.pins.instructions_sha256 ||
      sha256Value(readJson(path.join(runDir, "_models", "tool-definitions.json"))) !== proof.pins.tools_sha256) {
    throw new Error("Run identity, server instructions or saved tool definitions do not match their pins.");
  }
  const checkerMatches = checker.runtime_sha256 === proof.pins.runtime_sha256 && checker.lockfile_sha256 === proof.pins.lockfile_sha256;
  const requests = Object.entries(proof.planned).map(([id, count]) => {
    if (!validFolderName(id) || !Object.hasOwn(proof.cases, id) || !Number.isSafeInteger(count) || count < 1) {
      throw new Error("The manifest has an invalid planned repetition.");
    }
    const repetitions = Array.from({ length: count }, (_unused, i) => trial(runDir, id, i + 1, manifest.run_id, proof, checkerMatches));
    const complete = repetitions.every((item) => item.status === "pass" || item.status === "fail");
    return { request_id: id, planned: count, complete, same_check_results: complete ? new Set(repetitions.map(({ checks_sha256 }) => checks_sha256)).size === 1 : null,
      all_planned_pass: complete ? repetitions.every((item) => item.status === "pass") : null, repetitions };
  });
  const trials = requests.flatMap((row) => row.repetitions);
  const count = (status: Disposition) => trials.filter((row) => row.status === status).length;
  return { schema: "mutinybench.reproducibility/1", run_id: manifest.run_id, identity_sha256: proof.identity_sha256, pins: proof.pins, checker_matches: checkerMatches,
    totals: { planned: trials.length, pass: count("pass"), fail: count("fail"), unchecked: count("unchecked"),
      incomplete: count("incomplete"), excluded: count("excluded") }, requests };
}
