// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import { ECHO_REPLY } from "./agents/builtin";
import { effectiveAttribution } from "./attribution";
import { callFacts } from "./check-run";
import { fingerprintModel, stableJson } from "./fingerprint";
import { parseRequestSet } from "./plan";
import { gradePublicCase, publicSourceSha256, readPublicCohortSources, type PublicCohort } from "./public-cohort";
import { SUMMARY_SCHEMA, TRACE_SCHEMA, type RunSummary } from "./run-one";
import { appliedScriptTexts } from "./trace-scripts";

const arms = ["reference", "noop", "claim", "wrongTarget"] as const;
type Arm = typeof arms[number];
type Scope = "reference" | "noop" | "echo";
type Sources = ReturnType<typeof readPublicCohortSources>;
type Entry = Sources["references"][number]["entry"];
type Snapshot = NonNullable<Parameters<typeof gradePublicCase>[1]> & { modelId: string; revision: number };
const names: Record<Arm, Scope> = { reference: "reference", noop: "noop", claim: "echo", wrongTarget: "reference" };
const digest = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");

interface Manifest {
  readonly schema: string;
  readonly run_id: string;
  readonly agent_name: string;
  readonly agent_builtin: boolean;
  readonly repo_commit: string;
  readonly versions: Readonly<Record<string, unknown>>;
  readonly request_set_sha256: string;
  readonly request_set: { readonly sha256: string };
  readonly selected: readonly string[];
  readonly repeat: number;
  readonly approve: string;
  readonly time_limit_s: number;
  readonly tools_served: readonly unknown[];
  readonly server_instructions: string;
  readonly prompt_template: string;
}

function readFixed(root: string, parts: readonly string[], maximum: number): Buffer {
  let target = root;
  for (const [i, part] of parts.entries()) {
    target = path.join(target, part);
    const stat = lstatSync(target);
    if (stat.isSymbolicLink() || (i === parts.length - 1 ? !stat.isFile() || stat.size > maximum : !stat.isDirectory())) {
      throw new Error("Missing, redirected, or oversized benchmark evidence.");
    }
  }
  const bytes = readFileSync(target);
  if (bytes.length > maximum) throw new Error("Oversized benchmark evidence.");
  return bytes;
}

const json = <T>(bytes: Buffer) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as T;
const manifestMatch = (m: Manifest, arm: Arm, expected: string) =>
  m.schema === "mutinybench.manifest/1" && typeof m.run_id === "string" && m.run_id &&
  m.agent_name === names[arm] && m.agent_builtin === true && m.approve === "auto" &&
  m.request_set_sha256 === expected && m.request_set?.sha256 === expected &&
  /^[a-f0-9]{40}$/u.test(m.repo_commit) && m.versions?.repo_commit === m.repo_commit && m.versions.repo_dirty === false &&
  Number.isSafeInteger(m.repeat) && m.repeat >= 1 && Array.isArray(m.selected) &&
  Number.isFinite(m.time_limit_s) && m.time_limit_s > 0 &&
  Array.isArray(m.tools_served) && m.tools_served.length > 0 && typeof m.server_instructions === "string" && typeof m.prompt_template === "string";

function comparable(m: Manifest) {
  return stableJson([m.repo_commit, m.versions, m.approve, m.time_limit_s, m.tools_served, m.server_instructions, m.prompt_template]);
}

function snapshot(bytes: Buffer): Snapshot {
  const value = json<Snapshot>(bytes);
  if (!value || typeof value.modelId !== "string" || !value.modelId || !Number.isSafeInteger(value.revision) ||
      !value.elements || typeof value.elements !== "object" || Array.isArray(value.elements) ||
      !value.settings || !Array.isArray(value.connections)) throw new Error("Invalid native snapshot.");
  return value;
}

function readArm(root: string, manifest: Manifest, arm: Arm, entry: Entry, expectedRequest: unknown, sourcePin: string) {
  const unavailable = (reason: string) => ({ status: "unverified" as const, reason });
  const request = entry.request;
  if (!manifest.selected.includes(request.id)) return unavailable("case_not_selected");
  try {
    const prefix = [request.id, "1"];
    const summaryBytes = readFixed(root, [...prefix, "summary.json"], 2_000_000);
    const traceBytes = readFixed(root, [...prefix, "trace.jsonl"], 12_000_000);
    const summary = json<RunSummary>(summaryBytes);
    const events = new TextDecoder("utf-8", { fatal: true }).decode(traceBytes).split("\n").filter((line) => line.trim())
      .map((line) => JSON.parse(line) as { type: string; [key: string]: unknown });
    const first = events[0], last = events.at(-1), captured = events.find((e) => e.type === "model_captured");
    if (summary.schema !== SUMMARY_SCHEMA || summary.run_id !== manifest.run_id || summary.request_id !== request.id || summary.rep !== 1 ||
        summary.agent?.name !== names[arm] || summary.harness_fault !== null || summary.agent_exit?.code !== 0 ||
        summary.flags?.timed_out || effectiveAttribution(summary, events).attribution !== "agent" ||
        first?.type !== "run_start" || first.schema !== TRACE_SCHEMA || first.run_id !== manifest.run_id || first.request_id !== request.id ||
        first.rep !== 1 || first.agent !== names[arm] || stableJson(first.request) !== stableJson(expectedRequest) ||
        last?.type !== "run_end" || stableJson(last.reply) !== stableJson(summary.reply) || last.attribution !== summary.attribution ||
        stableJson(last.flags) !== stableJson(summary.flags) || !captured) return unavailable("attempt_incomplete_or_different");
    const calls = callFacts(events);
    const shouldSave = arm === "reference" || arm === "wrongTarget";
    if (shouldSave) {
      const scripts = appliedScriptTexts(calls);
      if (summary.applied.saved !== 1 || scripts.missing || scripts.texts.length !== 1 ||
          publicSourceSha256(scripts.texts[0]!) !== sourcePin) return unavailable("exact_script_not_saved");
    } else {
      const expectedReply = arm === "claim" ? ECHO_REPLY : "";
      if (calls.length || summary.applied.saved || summary.reply.text.trim() !== expectedReply) return unavailable("control_did_not_execute_as_declared");
    }
    const modelKey = request.setup_script ? `${request.model}+setup-${request.id}` : request.model;
    const beforeBytes = readFixed(root, ["_models", modelKey + ".model.json"], 40_000_000);
    const afterBytes = readFixed(root, [...prefix, "model-after.json"], 40_000_000);
    const before = snapshot(beforeBytes), after = snapshot(afterBytes);
    if (fingerprintModel(before).model_fp !== summary.model.before_fp || fingerprintModel(after).model_fp !== summary.model.after_fp ||
        captured.model_fp !== summary.model.after_fp || captured.revision !== after.revision ||
        before.revision !== summary.applied.revision_before || after.revision !== summary.applied.revision_after ||
        (shouldSave ? after.revision <= before.revision : after.revision !== before.revision) ||
        before.modelId !== summary.model.id || after.modelId !== summary.model.id) return unavailable("model_receipt_mismatch");
    return { status: "checked" as const, verdict: gradePublicCase(entry, before, after).verdict,
      before: digest(stableJson(before)), sha256: { start: digest(beforeBytes), final: digest(afterBytes), summary: digest(summaryBytes), trace: digest(traceBytes) } };
  } catch {
    return unavailable("unreadable_evidence");
  }
}

/** A one-trial readiness gate for the public model-only checker, not a model score or an official CI gate. */
export function qualifyPublicCohort(sourceDir: string, cohort: PublicCohort, runs: Readonly<Record<Arm, string>>, only: readonly string[]) {
  const { references, requestText, wrongRequestText } = readPublicCohortSources(sourceDir, cohort);
  const primary = new Map(parseRequestSet(requestText).map((row) => [row.id, row]));
  const wrong = new Map(parseRequestSet(wrongRequestText).map((row) => [row.id, row]));
  if (only.some((id) => !primary.has(id))) throw new Error("A selected ID is not in this pinned public cohort.");
  const workspace = arms.map((arm) => {
    const root = realpathSync(runs[arm]);
    const file = readFixed(root, ["manifest.json"], 512_000);
    const manifest = json<Manifest>(file);
    if (!manifestMatch(manifest, arm, digest(arm === "wrongTarget" ? wrongRequestText : requestText))) {
      throw new Error("A run is not the expected built-in arm on the exact staged requests and a clean source revision.");
    }
    return { arm, root, manifest, sha256: digest(file) };
  });
  const reference = workspace[0]!;
  if (new Set(workspace.map(({ root }) => root)).size !== arms.length ||
      new Set(workspace.map(({ manifest }) => manifest.run_id)).size !== arms.length ||
      workspace.some(({ manifest }) => comparable(manifest) !== comparable(reference.manifest))) {
    throw new Error("The control arms must be distinct runs on the same recorded runtime, tools, and settings.");
  }
  const results = references.filter(({ entry }) => !only.length || only.includes(entry.request.id)).map(({ entry, control }) => {
    const outputs = workspace.map(({ root, arm, manifest }) => ({ arm, ...readArm(root, manifest, arm, entry,
      (arm === "wrongTarget" ? wrong : primary).get(entry.request.id), arm === "wrongTarget" ? publicSourceSha256(control) : entry.spec.referenceSha256) }));
    const starts = new Set(outputs.flatMap((output) => output.status === "checked" ? [output.before] : []));
    const status = starts.size > 1 ? "starting_model_drift" : outputs.some((output) => output.status !== "checked" || output.verdict === "unchecked") ?
      "unverified" : outputs.some((output) => output.status === "checked" && output.verdict !== (output.arm === "reference" ? "pass" : "fail")) ?
        "not_ready" : "ready";
    return { id: entry.request.id, status, arms: outputs };
  });
  return { schema: "mutinybench.public-case-qualification/1", repoCommit: reference.manifest.repo_commit, publicSourceSha256: cohort.sourceSha256,
    cohortSha256: digest(stableJson(cohort)), runManifests: Object.fromEntries(workspace.map(({ arm, sha256 }) => [arm, sha256])),
    ready: results.length > 0 && results.every((result) => result.status === "ready"), results };
}
