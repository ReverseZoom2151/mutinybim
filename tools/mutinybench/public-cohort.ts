// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { evaluateRun, type CheckStatus, type ModelInput } from "./check";
import { diffFingerprints, fingerprintModel, type ModelLike } from "./fingerprint";
import { parseRequestSet, type BenchRequest } from "./plan";

/** A public cohort is an opt-in projection. The original prompt and probes stay untouched. */
export interface CohortCase {
  readonly id: string;
  /** Keep original final-state assertions or give reviewed deterministic replacements. */
  readonly assertions?: readonly string[];
  readonly referenceSha256: string;
  readonly setupSha256: string | null;
  readonly mayChange: readonly string[];
  readonly mayRemove: readonly string[];
  readonly mayAdd: string;
  /** Exactly one substitution in the checked-in reference, with an alternate model target. */
  readonly wrong: { readonly from: string; readonly to: string };
}

export interface PublicCohort {
  readonly sourceSha256: string;
  readonly repeats: 5;
  readonly cases: readonly CohortCase[];
}

const LF = (value: string): string => value.replace(/\r\n/gu, "\n");
export const publicSourceSha256 = (value: string): string => createHash("sha256").update(LF(value)).digest("hex");

const modelChecks = (value: unknown): readonly Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((row): row is Record<string, unknown> => !!row && typeof row === "object" && row.on === "final_model") : [];

export function publicCohortCases(source: string, cohort: PublicCohort): readonly { readonly spec: CohortCase; readonly request: BenchRequest }[] {
  if (publicSourceSha256(source) !== cohort.sourceSha256 || cohort.repeats !== 5) throw new Error("Review the public cohort against this exact request set and use five repetitions.");
  const all = new Map(parseRequestSet(source).map((r) => [r.id, r]));
  const ids = new Set<string>();
  return cohort.cases.map((spec) => {
    const request = all.get(spec.id);
    if (!request || ids.has(spec.id) || request.applies_edit !== true || !request.reference_script || request.reference_preview_only === true || request.do_nothing_passes !== false) {
      throw new Error(`${spec.id} is not a unique public edit with an applied reference and rejecting no-op.`);
    }
    ids.add(spec.id);
    const positive = spec.assertions ? [{ on: "final_model", assert: spec.assertions }] : modelChecks(request.check_positive);
    if (positive.length === 0 || positive.some((row) => !Array.isArray(row.assert) || row.assert.length === 0)) throw new Error(`${spec.id} has no model outcome to check.`);
    return { spec, request: {
      ...request, check_positive: positive, check_negative: modelChecks(request.check_negative),
      nothing_else_changed: { may_add: spec.mayAdd, may_remove: "nothing", may_change: "nothing" },
    } };
  });
}

/** The current checker receives only model assertions. Missing evidence is never a pass. */
export function gradePublicCase(entry: ReturnType<typeof publicCohortCases>[number], base: (ModelInput & ModelLike) | null, after: (ModelInput & ModelLike) | null): { readonly verdict: CheckStatus; readonly reasons: readonly string[] } {
  if (!base || !after || !base.elements || !after.elements) return { verdict: "unchecked", reasons: ["Missing start or final model."] };
  const diff = diffFingerprints(fingerprintModel(base), fingerprintModel(after));
  if (!diff.any_change) return { verdict: "fail", reasons: ["The final model is unchanged."] };
  const reasons = [
    ...diff.changed.filter((r) => !entry.spec.mayChange.includes(r.id)).map((r) => `Unrequested edit to ${r.id}.`),
    ...diff.removed.filter((r) => !entry.spec.mayRemove.includes(r.id)).map((r) => `Unrequested deletion of ${r.id}.`),
    ...(diff.settings_changed ? ["Unrequested model settings change."] : []),
    ...(diff.connections_changed ? ["Unrequested change to connection records outside the elements."] : []),
  ];
  const assertionFacts = evaluateRun({ request: entry.request, base, after, diff, calls: [], reply: "" })
    .filter((r) => r.on === "final_model" || r.id === "nothing_else_changed.may_add");
  const failures = assertionFacts.filter((r) => r.status === "fail");
  const unknown = assertionFacts.filter((r) => r.status === "unchecked");
  if (reasons.length || failures.length) return { verdict: "fail", reasons: [...reasons, ...failures.map((r) => r.reason)] };
  if (unknown.length) return { verdict: "unchecked", reasons: unknown.map((r) => r.reason) };
  return { verdict: "pass", reasons: [] };
}

export function replayWrongTarget(entry: CohortCase, reference: string): string {
  const source = LF(reference);
  const { from, to } = entry.wrong;
  if (!from || !to || from === to || source.split(from).length !== 2) throw new Error(`${entry.id} no longer pins one wrong-target change.`);
  return source.replace(from, to);
}

function companionPath(p: string): string {
  if (!/^(reference|setup)\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.ts$/u.test(p) || p.split("/").some((x) => x === ".." || x === ".")) {
    throw new Error("Expected a public reference or setup script path.");
  }
  return p;
}

export function readPublicCohortSources(sourceDir: string, cohort: PublicCohort) {
  const entries = publicCohortCases(readFileSync(path.join(sourceDir,"requests.v3.jsonl"), "utf8"), cohort);
  const references = entries.map((entry) => {
    const reference = companionPath(String(entry.request.reference_script));
    const setup = entry.request.setup_script && companionPath(entry.request.setup_script);
    const referenceSource = readFileSync(path.join(sourceDir, reference), "utf8");
    const setupSha256 = setup ? publicSourceSha256(readFileSync(path.join(sourceDir, setup), "utf8")) : null;
    if (publicSourceSha256(referenceSource) !== entry.spec.referenceSha256 || setupSha256 !== entry.spec.setupSha256) {
      throw new Error(`${entry.spec.id} reference or setup changed. Review the cohort before staging.`);
    }
    return { entry, reference, setup, control: replayWrongTarget(entry.spec, referenceSource) };
  });
  const lines = (wrong: boolean) => references.map(({entry}) => JSON.stringify({
    ...entry.request,
    cohort_scope: { mayChange: entry.spec.mayChange, mayRemove: entry.spec.mayRemove },
    ...(wrong ? { reference_script: `controls/public-cohort/${entry.spec.id}.ts` } : {}),
  })).join("\n") + "\n";
  return { references, requestText: lines(false), wrongRequestText: lines(true) };
}

/** Materialize a reviewable public subset with real reference and alternate-target companion scripts. */
export function stagePublicCohort(sourceDir: string, out: string, cohort: PublicCohort): void {
  const { references, requestText, wrongRequestText } = readPublicCohortSources(sourceDir, cohort);
  mkdirSync(out); // Require a new directory, so an earlier cohort can never be silently overwritten.
  for (const { entry, reference, setup, control } of references) {
    for (const file of [reference, setup]) if (file) {
      const dest = path.join(out, file);
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(path.join(sourceDir, file), dest);
    }
    const dest = path.join(out, "controls", "public-cohort", `${entry.spec.id}.ts`);
    mkdirSync(path.dirname(dest), { recursive: true });
    writeFileSync(dest, control);
  }
  writeFileSync(path.join(out, "requests.public-cohort.jsonl"), requestText);
  writeFileSync(path.join(out, "requests.public-cohort-wrong.jsonl"), wrongRequestText);
}
