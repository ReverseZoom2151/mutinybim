// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { stableJson } from "./fingerprint";

export const sha256Bytes = (value: string | Buffer): string => createHash("sha256").update(value).digest("hex");
export const sha256Value = (value: unknown): string => sha256Bytes(stableJson(value));
export const validFixtureKey = (key: string): boolean => /^[\w.-]+(?:\+setup-[\w.-]+)?$/.test(key);

export function writeEvidenceJson(file: string, value: unknown): void {
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

export interface RunPins {
  readonly repo_commit: string;
  readonly source_status: "clean" | "changed_or_unknown";
  readonly lockfile_sha256: string;
  readonly runtime_sha256: string;
  readonly tools_sha256: string;
  readonly instructions_sha256: string;
  readonly command_sha256: string;
  readonly prompt_template_sha256: string;
  readonly request_set_sha256: string;
  readonly agent_name: string;
  readonly agent_model: "not_applicable" | "not_declared" | { readonly declared: string };
  readonly approve: "auto" | "ask";
  readonly jobs: number;
  readonly time_limit_s: number;
}

export interface CasePins {
  readonly request_sha256: string;
  readonly fixture_key: string;
  readonly setup_source_sha256: string | null;
  readonly reference_source_sha256: string | null;
}

/** Expected repetitions are per request. A later selection need not have the same number of trials. */
export interface RunEvidence {
  readonly schema: "mutinybench.run-pins/1";
  readonly identity_sha256: string;
  readonly pins: RunPins;
  readonly cases: Readonly<Record<string, CasePins>>;
  readonly fixtures: Readonly<Record<string, string>>;
  readonly native_import_receipts?: Readonly<Record<string, string>>;
  readonly planned: Readonly<Record<string, number>>;
}

export interface AttemptPinInput {
  readonly identity_sha256: string;
  readonly case: CasePins;
  readonly fixtureSha256: () => string | null;
}

export interface AttemptEvidence {
  readonly schema: "mutinybench.attempt-pins/1";
  readonly identity_sha256: string;
  readonly case: CasePins;
  readonly fixture_sha256: string | null;
  readonly prompt_sha256: string | null;
  readonly trace_sha256: string;
  readonly summary_sha256: string;
  readonly model_after_sha256: string | null;
}

export function newRunEvidence(pins: RunPins): RunEvidence {
  return { schema: "mutinybench.run-pins/1", identity_sha256: sha256Value(pins), pins, cases: {}, fixtures: {}, planned: {} };
}

export function runPinChanges(saved: RunEvidence, current: RunEvidence): string[] {
  if (saved.schema !== current.schema || saved.identity_sha256 !== sha256Value(saved.pins)) return ["manifest evidence is inconsistent"];
  return (Object.keys(current.pins) as (keyof RunPins)[])
    .filter((key) => sha256Value(saved.pins[key]) !== sha256Value(current.pins[key]));
}

export function digestFile(file: string): string {
  return sha256Bytes(readFileSync(file));
}
