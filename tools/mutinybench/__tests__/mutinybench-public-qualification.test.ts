/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { ECHO_REPLY } from "../agents/builtin";
import { fingerprintModel } from "../fingerprint";
import { parseRequestSet } from "../plan";
import { publicSourceSha256, readPublicCohortSources, type PublicCohort } from "../public-cohort";
import { qualifyPublicCohort } from "../public-cohort-qualification";
import { SUMMARY_SCHEMA, TRACE_SCHEMA } from "../run-one";

const sha = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const id = "SYN-01";
const source = 'set({level: "a"});\n';
const task = JSON.stringify({ id, task: "edit_existing", discipline: "architecture", clarity: "well_specified",
  model: "synthetic", request: "Set level A to Target.", applies_edit: true, do_nothing_passes: false,
  reference_script: "reference/SYN-01.ts", setup_script: null, check_positive: [{ on: "final_model", assert: ["level where id = a: name = Target"] }] });
const cohort: PublicCohort = { sourceSha256: publicSourceSha256(task), repeats: 5, cases: [{
  id, referenceSha256: publicSourceSha256(source), setupSha256: null, mayChange: ["a"], mayRemove: [],
  mayAdd: "nothing", wrong: { from: 'level: "a"', to: 'level: "b"' },
}] };
const model = (a: string, b: string, revision: number) => ({ modelId: "synthetic", revision, settings: {}, connections: [],
  elements: { a: { kind: "level", id: "a", name: a }, b: { kind: "level", id: "b", name: b } } });
const sha1 = "a".repeat(40);
type Transform = "same" | "source" | "wrong-pass" | "starting-model" | "draft-only" | "missing" | "fault" | "wrong-manifest";
function fixture(root: string, variation: Transform) {
  const sources = path.join(root, "source");
  mkdirSync(path.join(sources, "reference"), { recursive: true });
  writeFileSync(path.join(sources, "requests.v3.jsonl"), task);
  writeFileSync(path.join(sources, "reference/SYN-01.ts"), source);
  const staged = readPublicCohortSources(sources, cohort);
  const runs = { reference: "", noop: "", claim: "", wrongTarget: "" };
  const emit = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value));
  for (const [arm, agent] of [["reference", "reference"], ["noop", "noop"], ["claim", "echo"], ["wrongTarget", "reference"]] as const) {
    const run = path.join(root, arm);
    runs[arm] = run;
    const runId = arm;
    const requestSet = arm === "wrongTarget" ? staged.wrongRequestText : staged.requestText;
    const pin = sha(variation === "wrong-manifest" && arm === "wrongTarget" ? staged.requestText : requestSet);
    const before = model("A", variation === "starting-model" && arm === "wrongTarget" ? "Drift" : "B", 2);
    const saving = arm === "reference" || (arm === "wrongTarget" && variation !== "draft-only");
    const after = arm === "reference" || (arm === "wrongTarget" && variation === "wrong-pass") ? model("Target", "B", 3) :
      saving ? model("A", "Target", 3) : before;
    const attempt = path.join(run, id, "1");
    mkdirSync(attempt, { recursive: true });
    mkdirSync(path.join(run, "_models"));
    emit(path.join(run, "manifest.json"), { schema: "mutinybench.manifest/1", run_id: runId, repo_commit: sha1,
      versions: { repo_commit: sha1, repo_dirty: false }, approve: "auto", time_limit_s: 30, server_instructions: "not copied",
      prompt_template: "not copied", tools_served: [{ name: "bim_run_script" }], request_set: { sha256: pin },
      request_set_sha256: pin, agent_name: agent, agent_builtin: true, selected: [id], repeat: 1 });
    emit(path.join(run, "_models/synthetic.model.json"), before);
    const scenarioFault = variation === "fault" && arm === "wrongTarget";
    const attribution = scenarioFault ? "environment" : "agent";
    const reply = { text: arm === "claim" ? ECHO_REPLY : "" };
    const flags = { timed_out: false };
    const afterFp = fingerprintModel(after).model_fp;
    emit(path.join(attempt, "summary.json"), { schema: SUMMARY_SCHEMA, run_id: runId, request_id: id, rep: 1, agent: { name: agent },
      attribution, harness_fault: null, agent_exit: { code: 0 }, reply, flags,
      applied: { saved: saving ? 1 : 0, revision_before: 2, revision_after: after.revision },
      model: { id: "synthetic", before_fp: fingerprintModel(before).model_fp, after_fp: afterFp } });
    if (variation === "missing" && arm === "noop") continue;
    emit(path.join(attempt, "model-after.json"), after);
    const script = arm === "reference" || variation === "source" ? source : staged.references[0]!.control;
    const events = [
      { type: "run_start", schema: TRACE_SCHEMA, run_id: runId, request_id: id, rep: 1, agent, request: parseRequestSet(requestSet)[0] },
      ...(saving ? [{ type: "tool_call_start", name: "bim_apply_output", seq: 1, call_id: "one", arguments: { script: { source: script } } },
        { type: "tool_call_end", call_id: "one", status: "saved" }] : []),
      { type: "model_captured", model_fp: afterFp, revision: after.revision },
      { type: "run_end", attribution, reply, flags },
    ];
    writeFileSync(path.join(attempt, "trace.jsonl"), events.map((row) => JSON.stringify(row)).join("\n"));
  }
  return () => qualifyPublicCohort(sources, cohort, runs, [id]);
}

it.each([
  ["same", "ready"], ["source", "unverified"], ["wrong-pass", "not_ready"], ["starting-model", "starting_model_drift"],
  ["draft-only", "unverified"], ["missing", "unverified"], ["fault", "unverified"], ["wrong-manifest", "throws"],
] as const)("qualifies the exact four saved arms and correctly handles %s", (variation, expected) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mutinybench-cohort-"));
  try {
    const read = fixture(root, variation);
    if (expected === "throws") { expect(read).toThrow(/expected built-in arm/u); return; }
    const result = read();
    expect(result.ready).toBe(expected === "ready");
    expect(result.results[0]?.status).toBe(expected);
    expect(JSON.stringify(result)).not.toContain("Set level A");
    expect(JSON.stringify(result)).not.toContain(ECHO_REPLY);
    if (expected === "ready") {
      expect(result.results[0]?.arms).toMatchObject([
        { arm: "reference", verdict: "pass" }, { arm: "noop", verdict: "fail" },
        { arm: "claim", verdict: "fail" }, { arm: "wrongTarget", verdict: "fail" },
      ]);
    }
  } finally { rmSync(root, { force: true, recursive: true }); }
});
