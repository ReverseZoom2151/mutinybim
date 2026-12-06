// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { validateModel, type ModelState } from "@permitzip/bim-kernel";
import { evaluateCheckProfiles, parseCheckProfile, type CheckProfile, type CheckProfileStage, type Finding } from "@permitzip/bim-lint";
import { effectiveAttribution } from "./attribution";
import { counts, evaluateRun, verdictOf } from "./check";
import { callFacts } from "./check-run";
import { diffFingerprints, fingerprintModel, stableJson } from "./fingerprint";
import { validFolderName } from "./plan";
import { SUMMARY_SCHEMA, TRACE_SCHEMA, type RunSummary } from "./run-one";

const sha512 = (bytes: string | Buffer) => createHash("sha512").update(bytes).digest("hex");
const isPin = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{128}$/.test(v);
const numberOrNull = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
const rank = { info: 0, warning: 1, error: 2 } as const;

function bounded(file: string, cap = 16_000_000): Buffer {
  if (statSync(file).size > cap) throw new Error("An audit input is larger than its allowed size.");
  const bytes = readFileSync(file);
  if (bytes.length > cap) throw new Error("An audit input changed size during read.");
  return bytes;
}

function pinned(file: string, pin: unknown, cap?: number): Buffer {
  if (!isPin(pin)) throw new Error("No exact SHA-512 is available. Use a newly captured benchmark run.");
  const content = bounded(file, cap);
  if (sha512(content) !== pin) throw new Error("Audit input bytes do not match the recorded SHA-512.");
  return content;
}

const json = (bytes: Buffer) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;

function nativeModel(bytes: Buffer): ModelState {
  const raw = json(bytes) as Partial<ModelState> | null;
  if (!raw || typeof raw.modelId !== "string" || !Number.isSafeInteger(raw.revision) || !raw.elements ||
    typeof raw.elements !== "object" || Array.isArray(raw.elements) || !Array.isArray(raw.connections) || !raw.settings) {
    throw new Error("The captured input is not a native model snapshot.");
  }
  return raw as ModelState;
}

function findingDelta(before: readonly Finding[], after: readonly Finding[]) {
  const left = new Map(before.map((f) => [f.id, f]));
  const right = new Map(after.map((f) => [f.id, f]));
  const compact = (f: Finding) => ({ id: f.id, rule: f.rule, ruleVersion: f.ruleVersion ?? "1", severity: f.severity, elements: f.elementIds });
  const added = after.filter((f) => !left.has(f.id));
  const escalated = after.filter((f) => left.has(f.id) && rank[f.severity] > rank[left.get(f.id)!.severity]);
  const removed = before.filter((f) => !right.has(f.id));
  return {
    added: added.length, removed: removed.length, escalated: escalated.length,
    addedErrors: added.filter((f) => f.severity === "error").length,
    escalatedToError: escalated.filter((f) => f.severity === "error").length,
    addedSample: added.slice(0, 20).map(compact), removedSample: removed.slice(0, 20).map(compact),
    escalatedSample: escalated.slice(0, 20).map(compact),
  };
}

type Options = { readonly requestId: string; readonly rep: number; readonly stage: CheckProfileStage;
  readonly profiles?: readonly { profile: CheckProfile; sha512: string }[]; readonly manifestSha512?: string };

/** Re-read actual archived inputs offline. No scripts, model changes, network or output files. */
export function auditPolicyCase(runDir: string, opts: Options) {
  if (!validFolderName(opts.requestId) || !Number.isSafeInteger(opts.rep) || opts.rep < 1 ||
    !["author", "review", "issue"].includes(opts.stage)) throw new Error("Name a valid request, repetition and policy stage.");
  const manifestPath = path.join(runDir, "manifest.json");
  const manifestBytes = opts.manifestSha512 ? pinned(manifestPath, opts.manifestSha512, 400_000) : bounded(manifestPath, 400_000);
  const manifest = json(manifestBytes) as { schema?: string; run_id?: string; selected?: string[]; repeat?: number; request_set?: { sha256?: string };
    versions?: { repo_commit?: string; repo_dirty?: boolean } };
  if (manifest.schema !== "mutinybench.manifest/1" || !manifest.run_id || !Array.isArray(manifest.selected) ||
    !manifest.selected.includes(opts.requestId) || !Number.isSafeInteger(manifest.repeat) || opts.rep > manifest.repeat! ||
    !/^[a-f0-9]{64}$/.test(manifest.request_set?.sha256 ?? "")) throw new Error("The pair is not in the retained run manifest.");
  const dir = path.join(runDir, opts.requestId, String(opts.rep));
  const summaryBytes = bounded(path.join(dir, "summary.json"), 4_000_000);
  const summary = json(summaryBytes) as RunSummary;
  if (summary.schema !== SUMMARY_SCHEMA || summary.run_id !== manifest.run_id || summary.request_id !== opts.requestId || summary.rep !== opts.rep ||
    !summary.request || !validFolderName(summary.request.model)) throw new Error("The saved benchmark summary does not match the selected run and request.");
  const trace = pinned(path.join(dir, "trace.jsonl"), summary.evidence_sha512?.trace);
  const events = trace.toString("utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line) as Record<string, unknown>);
  const started = events[0];
  const ended = events.at(-1);
  if (started?.type !== "run_start" || started.schema !== TRACE_SCHEMA || started.run_id !== summary.run_id ||
    started.request_id !== opts.requestId || started.rep !== opts.rep || ended?.type !== "run_end" ||
    stableJson(ended.usage) !== stableJson(summary.usage) || stableJson(ended.reply) !== stableJson(summary.reply)) {
    throw new Error("The captured trace does not match the saved run summary.");
  }
  const request = started.request as Record<string, unknown> | undefined;
  if (!request || request.id !== opts.requestId || request.model !== summary.request.model ||
    (request.setup_script ?? null) !== (summary.request.setup_script ?? null)) throw new Error("The trace request does not match the captured starting model.");
  const attribution = effectiveAttribution(summary, events).attribution;
  if (attribution !== "agent") return {
    status: "not_checked", runId: summary.run_id, requestId: opts.requestId, rep: opts.rep,
    reason: "This outcome was not attributed to the agent.", attribution,
  };
  const key = summary.request.setup_script ? summary.request.model + "+setup-" + opts.requestId : summary.request.model;
  const before = nativeModel(pinned(path.join(runDir, "_models", key + ".model.json"), summary.evidence_sha512?.before));
  const after = nativeModel(pinned(path.join(dir, "model-after.json"), summary.evidence_sha512?.after));
  const left = fingerprintModel(before);
  const right = fingerprintModel(after);
  if (left.model_fp !== summary.model.before_fp || right.model_fp !== summary.model.after_fp ||
    before.revision !== summary.applied.revision_before || after.revision !== summary.applied.revision_after ||
    (before.modelId !== summary.model.id || after.modelId !== summary.model.id)) throw new Error("The native snapshots do not match the benchmark model and revisions.");
  installFirstPartyAddOns();
  const calls = callFacts(events);
  const items = evaluateRun({ request, base: before, after, diff: diffFingerprints(left, right), calls, reply: summary.reply.text });
  const verdict = verdictOf(items);
  const chart = counts(items);
  const modelItems = items.filter((item) => item.on === "final_model" || item.on === "model_diff");

  const profiles = opts.profiles ?? [];
  const checked = (model: ModelState) => {
    let findings: readonly Finding[] = [];
    const result = evaluateCheckProfiles(model, opts.stage, profiles.map((row) => row.profile), 20, (rows) => { findings = rows; });
    const nativeIssues = validateModel(model);
    return { result, findings, nativeIssues };
  };
  const b = checked(before);
  const a = checked(after);
  const blockers = a.result.findingCounts.error + a.result.requiredNotCheckedCount + a.nativeIssues.length;
  const outcome = blockers || verdict === "fail" ? "fail" : verdict === "unchecked" || chart.unchecked ? "not_checked" : "pass";
  const evidence = {
    manifestSha512: sha512(manifestBytes), summarySha512: sha512(summaryBytes),
    startingModelSha512: summary.evidence_sha512!.before, finalModelSha512: summary.evidence_sha512!.after,
    traceSha512: summary.evidence_sha512!.trace, requestSetSha256: manifest.request_set!.sha256,
    capturedRepoCommit: manifest.versions?.repo_commit ?? null, capturedRepoDirty: manifest.versions?.repo_dirty ?? null,
    ruleCoverageSha512: sha512(stableJson(a.result.configuredRules)),
    profiles: profiles.map(({ profile, sha512 }) => ({ id: profile.id, revision: profile.revision, layer: profile.layer, sha512 })),
  };
  return {
    schema: "mutinybench.staged-policy-audit/v1", status: outcome, runId: summary.run_id, requestId: opts.requestId, rep: opts.rep,
    stage: opts.stage, scope: "offline_saved_native_model_only", requestOutcome: { verdict, counts: chart, modelEvidence: { verdict: verdictOf(modelItems), counts: counts(modelItems) } },
    policy: { blockers, before: { lint: b.result.findingCounts, nativeIssues: b.nativeIssues.length, requiredNotChecked: b.result.requiredNotCheckedCount },
      after: { lint: a.result.findingCounts, nativeIssues: a.nativeIssues.length, requiredNotChecked: a.result.requiredNotCheckedCount },
      severityDelta: findingDelta(b.findings, a.findings), reasonsNotChecked: a.result.requiredNotChecked },
    evidence,
    usage: { reportedInputTokens: numberOrNull(summary.usage?.input_tokens), reportedOutputTokens: numberOrNull(summary.usage?.output_tokens),
      reportedCostUsd: numberOrNull(summary.usage?.cost_usd), model: summary.usage?.model ?? null,
      toolCalls: calls.length, wallMs: numberOrNull(summary.wall_ms) },
  };
}

export function readAuditProfile(file: string, hash: string): { profile: CheckProfile; sha512: string } {
  return { profile: parseCheckProfile(json(pinned(file, hash, 32_000))), sha512: hash };
}
