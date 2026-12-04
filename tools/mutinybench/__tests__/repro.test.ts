/** @jest-environment node */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { diffFingerprints, fingerprintModel } from "../fingerprint";
import { diagnoseRuntime, reproducibilityReport } from "../repro";
import { newRunEvidence, runPinChanges, sha256Bytes, sha256Value, type RunPins } from "../run-evidence";
import type { TraceEvent } from "../wire";

const request = { id: "SAMPLE", task: "scope", model: "fixture", setup_script: null, request: "Keep the synthetic fixture unchanged.",
  require_unchanged_model: true };
const tools = [{ name: "bim_run_script", inputSchema: { type: "object" }, description: "Run the check." }];
const instructions = "Use the synthetic fixture.";
const casePin = { request_sha256: sha256Value(request), fixture_key: "fixture", setup_source_sha256: null, reference_source_sha256: null };
const model = { revision: 1, elements: [{ id: "sample", kind: "wall", name: "Control" }], settings: {}, connections: [] };
const runPins: RunPins = { repo_commit: "a".repeat(40), source_status: "clean", lockfile_sha256: sha256Bytes("lock"),
  runtime_sha256: sha256Bytes("runtime"), tools_sha256: sha256Value(tools), instructions_sha256: sha256Bytes(instructions),
  command_sha256: sha256Bytes("local control"), prompt_template_sha256: sha256Bytes("prompt"),
  request_set_sha256: sha256Value([request]), agent_name: "test-control", agent_model: "not_applicable", approve: "ask", jobs: 1, time_limit_s: 30 };

function fixture(repetitions: number) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "mutiny-repro-test-"));
  const file = (...sections: string[]) => path.join(dir, ...sections);
  const save = (f: string, value: unknown) => writeFileSync(f, JSON.stringify(value));
  const proof = { ...newRunEvidence(runPins), fixtures: { fixture: sha256Value(model) }, planned: { SAMPLE: repetitions }, cases: { SAMPLE: casePin } };
  mkdirSync(file("_models"));
  writeFileSync(file("_models", "fixture.model.json"), JSON.stringify(model));
  save(file("_models", "tool-definitions.json"), tools);
  const exactFixture = sha256Bytes(JSON.stringify(model));
  save(file("manifest.json"), { run_id: "example-run", server_instructions: instructions, reproducibility: { ...proof, fixtures: { fixture: exactFixture } } });
  function attempt(rep: number, changed = false, fault: TraceEvent[] = []) {
    const d = file("SAMPLE", String(rep));
    mkdirSync(path.join(d, "agent-io"), { recursive: true });
    const after = changed ? { ...model, revision: 2 } : model;
    const baseline = fingerprintModel(model), result = fingerprintModel(after);
    const summary = JSON.stringify({ run_id: "example-run", request_id: "SAMPLE", rep, attribution: "agent",
      reply: { text: "" }, flags: { timed_out: false }, request: { model: "fixture", setup_script: null },
      model: { before_fp: baseline.model_fp, after_fp: result.model_fp, diff: diffFingerprints(baseline, result) } });
    const trace = [{ type: "run_start", request }, ...fault, { type: "run_end", attribution: "agent" }].map((row) => JSON.stringify(row)).join("\n");
    const prompt = "Synthetic prompt.";
    const afterText = JSON.stringify(after);
    const put = (name: string, text: string) => writeFileSync(path.join(d, name), text);
    put("trace.jsonl", trace);
    put("summary.json", summary);
    put("agent-io/prompt.txt", prompt);
    put("model-after.json", afterText);
    save(path.join(d, "attempt-pins.json"), { schema: "mutinybench.attempt-pins/1", identity_sha256: proof.identity_sha256, case: casePin,
      fixture_sha256: exactFixture, trace_sha256: sha256Bytes(trace), prompt_sha256: sha256Bytes(prompt), summary_sha256: sha256Bytes(summary),
      model_after_sha256: sha256Bytes(afterText) });
  }
  return { file, attempt, report: () => reproducibilityReport(dir, runPins), dir };
}

it("re-opens the same exact fixture and compares check details without ever counting missing repetitions", () => {
  const f = fixture(2);
  f.attempt(1);
  expect(f.report().requests[0]).toMatchObject({ planned: 2, all_planned_pass: null, repetitions: [
    { status: "pass" }, { status: "incomplete", reason: "planned_attempt_missing_or_interrupted" },
  ] });
  f.attempt(2);
  expect(f.report().requests[0]).toMatchObject({ same_check_results: true, all_planned_pass: true, complete: true });
  expect(reproducibilityReport(f.dir, { ...runPins, runtime_sha256: "other" }).requests[0]).toMatchObject({ all_planned_pass: null,
    repetitions: [{ reason: "checker_runtime_does_not_match_run" }, { reason: "checker_runtime_does_not_match_run" }] });
  writeFileSync(f.file("SAMPLE", "2", "agent-io", "prompt.txt"), "A different prompt.");
  expect(f.report().requests[0]?.repetitions[1]).toMatchObject({ status: "incomplete", reason: "attempt_bytes_mismatch" });
  writeFileSync(f.file("_models", "fixture.model.json"), JSON.stringify({ ...model, revision: 22 }));
  expect(f.report().requests[0]?.repetitions[0]).toMatchObject({ status: "incomplete", reason: "fixture_mismatch" });
});

it("detects runtime configuration drift, including a changed schema with the same tool description", () => {
  const base = newRunEvidence(runPins);
  const current = newRunEvidence({ ...runPins, approve: "auto", jobs: 2,
    tools_sha256: sha256Value([{ ...tools[0], inputSchema: { type: "null" } }]) });
  expect(runPinChanges(base, current)).toEqual(["tools_sha256", "approve", "jobs"]);
  const f = fixture(1);
  writeFileSync(f.file("_models", "tool-definitions.json"), "[]");
  expect(() => f.report()).toThrow(/tool definitions do not match/i);
});

const crash = (message: string, code = "runner_error"): TraceEvent => ({ type: "tool_call_end", name: "bim_run_script", seq: 3,
  result: { status: "stopped", code, message } });

it("keeps product response protocol faults separate from infrastructure, normal refusals and a real wrong result", () => {
  const invalid = crash("the script process printed something that isn't a result");
  const down = crash("the script exited before it was ready");
  const ordinary = crash("The spacing rule refused the script.", "step_refused");
  const f = fixture(5);
  f.attempt(1, true, [invalid]);
  f.attempt(2, true, [down]);
  f.attempt(3, true, [ordinary]);
  f.attempt(4, false, [ordinary]);
  f.attempt(5, false, [invalid]);
  expect(f.report().totals).toEqual({ planned: 5, pass: 2, fail: 1, unchecked: 0, incomplete: 0, excluded: 2 });
  expect(f.report().requests[0]?.repetitions).toMatchObject([
    { status: "excluded", verdict: "fail", fault: { kind: "product_runtime", source: "runner_result_protocol", seq: 3 } },
    { status: "excluded", fault: { kind: "environment" } },
    { status: "fail" }, { status: "pass" }, { status: "pass", fault: { kind: "product_runtime" } },
  ]);
  expect(diagnoseRuntime({ attribution: "environment", environment: { source: "agent_service", tool: "agent", seq: 0, message: "provider refused" }, harness_fault: null }, []))
    .toEqual({ kind: "environment", source: "agent_service" });
  expect(diagnoseRuntime({ attribution: "harness_fault", harness_fault: { stage: "runner_health", message: "the script runner didn't start" } }, []))
    .toEqual({ kind: "environment", source: "script_runner_health" });
  expect(diagnoseRuntime({ attribution: "agent", harness_fault: null }, [crash("unknown disconnection")])?.kind).toBe("unclassified_runtime");
});
