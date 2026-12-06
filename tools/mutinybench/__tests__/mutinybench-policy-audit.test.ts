/** @jest-environment node */
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { executeCommand } from "@permitzip/bim-kernel";
import { starterModel } from "@permitzip/bim-mcp/local";
import { fingerprintModel } from "../fingerprint";
import { auditPolicyCase, readAuditProfile } from "../policy-audit";
import { SUMMARY_SCHEMA, TRACE_SCHEMA } from "../run-one";

let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "mutinybench-policy-")); });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });
const sha = (bytes: string | Buffer) => createHash("sha512").update(bytes).digest("hex");
const usage = { input_tokens: 120, output_tokens: 14, model: "synthetic-usage-placeholder" };
const reply = { text: "", source: "none", chars: 0 };
const request = { id: "PX-01", model: "starter", setup_script: null, request: "Make the synthetic empty plan.",
  check_positive: [{ on: "final_model", assert: ["view: count = 1"] }] };

function capture(edited: boolean, opts: { environment?: boolean; legacy?: boolean; usage?: typeof usage | null } = {}) {
  const prior = starterModel("starter");
  const proposed = executeCommand(prior, { type: "create_view", viewId: "empty", viewType: "floor_plan", name: "Synthetic proof",
    props: { level: "Level 1" }, crop: { min: { x: 0, y: 0 }, max: { x: 7000, y: 6000 } } });
  if (!proposed.ok) throw new Error(proposed.error.message);
  const model = edited ? proposed.model : prior;
  const before = JSON.stringify(prior);
  const after = JSON.stringify(model);
  const requestFolder = path.join(dir, request.id, "1");
  mkdirSync(requestFolder, { recursive: true });
  mkdirSync(path.join(dir, "_models"), { recursive: true });
  const retained = path.join(dir, "_models", "starter.model.json");
  const afterPath = path.join(requestFolder, "model-after.json");
  const tracePath = path.join(requestFolder, "trace.jsonl");
  const summaryPath = path.join(requestFolder, "summary.json");
  const runId = "synthetic-control";
  const reported = opts.usage === undefined ? usage : opts.usage;
  const attribution = opts.environment ? "environment" : "agent";
  const events = [
    { type: "run_start", schema: TRACE_SCHEMA, request_id: request.id, rep: 1, run_id: runId, request },
    { type: "run_end", attribution, reply, usage: reported },
  ].map((e) => JSON.stringify(e)).join("\n") + "\n";
  const manifest = JSON.stringify({ schema: "mutinybench.manifest/1", run_id: runId, selected: [request.id], repeat: 1,
    request_set: { sha256: "1".repeat(64) }, versions: { repo_commit: "synthetic-fixture", repo_dirty: false } });
  const summary = JSON.stringify({ schema: SUMMARY_SCHEMA, run_id: runId, request_id: request.id, rep: 1, request, attribution, reply, usage: reported,
    model: { id: "starter", before_fp: fingerprintModel(prior).model_fp, after_fp: fingerprintModel(model).model_fp },
    applied: { revision_before: prior.revision, revision_after: model.revision }, wall_ms: 10,
    ...(opts.legacy ? {} : { evidence_sha512: { before: sha(before), after: sha(after), trace: sha(events) } }),
  });
  writeFileSync(path.join(dir, "manifest.json"), manifest);
  writeFileSync(retained, before);
  writeFileSync(afterPath, after);
  writeFileSync(tracePath, events);
  writeFileSync(summaryPath, summary);
  return { manifest, retained, afterPath, tracePath, summaryPath };
}
const audit = (profiles: Parameters<typeof auditPolicyCase>[1]["profiles"] = []) =>
  auditPolicyCase(dir, { requestId: request.id, rep: 1, stage: "issue", profiles });

test("keeps a native model task pass separate from issue-stage regression and reported cost", () => {
  const fixture = capture(true);
  const profile = JSON.stringify({ schema: "mutiny.check-profile/v1", id: "fixture-firm", revision: 1, layer: "firm",
    stages: { issue: [{ rule: "view-shows-nothing", version: 1, severityFloor: "error" }] } });
  const file = path.join(dir, "firm.json");
  writeFileSync(file, profile);
  const policy = readAuditProfile(file, sha(profile));
  expect(audit()).toMatchObject({ status: "pass", requestOutcome: { verdict: "pass" }, policy: { blockers: 0, severityDelta: { added: 1, addedErrors: 0 } } });
  expect(audit([policy])).toMatchObject({ status: "fail", requestOutcome: { verdict: "pass" }, policy: { blockers: 1,
    severityDelta: { added: 1, addedErrors: 1, addedSample: [expect.objectContaining({ rule: "view-shows-nothing", severity: "error" })] } },
    usage: { reportedInputTokens: 120, reportedOutputTokens: 14, reportedCostUsd: null },
    evidence: { finalModelSha512: sha(readFileSync(fixture.afterPath)), profiles: [expect.objectContaining({ sha512: sha(profile) })] } });
});

test("rejects a no-op that leaves a clean policy outcome without assuming unreported tokens are zero", () => {
  capture(false, { usage: null });
  expect(audit()).toMatchObject({ status: "fail", requestOutcome: { verdict: "fail" }, policy: { blockers: 0 },
    usage: { reportedInputTokens: null, reportedOutputTokens: null, reportedCostUsd: null } });
});

test.each(["retained", "afterPath", "tracePath"] as const)("refuses same-length changed bytes for %s", (key) => {
  const fixture = capture(true);
  const bytes = readFileSync(fixture[key]);
  bytes[10] = bytes[10] === 65 ? 66 : 65;
  writeFileSync(fixture[key], bytes);
  expect(() => audit()).toThrow("recorded SHA-512");
});

test("holds environment failures and rejects prior captures that have no exact SHA-512", () => {
  capture(false, { environment: true });
  expect(audit()).toMatchObject({ status: "not_checked", attribution: "environment" });
  capture(true, { legacy: true });
  expect(() => audit()).toThrow("newly captured");
});
