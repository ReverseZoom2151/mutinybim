// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalJson, type ModelState } from "@permitzip/bim-kernel";
import { CHECK_PROFILE_STAGES, evaluateCheckProfiles, parseCheckProfile, type CheckProfile, type CheckProfileStage } from "@permitzip/bim-lint";
import { validationIssues } from "@permitzip/bim-sync";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
export const checkSha512 = (bytes: Uint8Array | string) => createHash("sha512").update(bytes).digest("hex");

export type CheckProfileFiles = {
  readonly stage: string;
  readonly firm?: string;
  readonly firmHash?: string;
  readonly project?: string;
  readonly projectHash?: string;
};

export async function loadCheckProfiles(io: MutinyIo, opts: CheckProfileFiles) {
  if (!(CHECK_PROFILE_STAGES as readonly string[]).includes(opts.stage)) throw new Error("Choose the author, review or issue check stage.");
  const stage = opts.stage as CheckProfileStage;
  async function open(path: string | undefined, pin: string | undefined, layer: "firm" | "project") {
    if (!path && !pin) return null;
    if (!path || !pin || !/^[a-f0-9]{128}$/.test(pin)) throw new Error("Supply the " + layer + " profile and its exact SHA-512 digest.");
    const bytes = await io.readFile(path);
    if (bytes.length > 32_000) throw new Error("The " + layer + " check profile exceeds 32 KB.");
    if (checkSha512(bytes) !== pin) throw new Error("The " + layer + " check profile bytes do not match the SHA-512 digest.");
    const profile = parseCheckProfile(JSON.parse(decode(bytes)));
    if (profile.layer !== layer) throw new Error("The " + layer + " input is not a " + layer + " profile.");
    return { profile, sha512: pin };
  }
  const [firm, project] = await Promise.all([open(opts.firm, opts.firmHash, "firm"), open(opts.project, opts.projectHash, "project")]);
  return { stage, inputs: [firm, project].filter((row) => row !== null) };
}

export function evaluateSavedCheck(model: ModelState, modelDigest: string, stage: CheckProfileStage,
  inputs: readonly { readonly profile: CheckProfile; readonly sha512: string }[], opts: { readonly strict: boolean; readonly max: number }) {
  let findingsSha512 = "";
  const checked = evaluateCheckProfiles(model, stage, inputs.map((row) => row.profile), opts.max, (findings) => {
    findingsSha512 = checkSha512(canonicalJson(findings));
  });
  const modelChecks = validationIssues(model, Math.min(100, opts.max));
  const blockers = checked.findingCounts.error + (opts.strict ? checked.findingCounts.warning : 0) +
    modelChecks.total + checked.requiredNotCheckedCount;
  const { configuredRules, ...summary } = checked;
  const receipt = {
    schema: "mutiny.saved-check-receipt/v1", modelId: model.modelId, revision: model.revision, modelSha512: modelDigest,
    stage, ruleset: checked.ruleset, strict: opts.strict, configuredRuleCount: configuredRules.length,
    configurationSha512: checkSha512(canonicalJson({ stage, ruleset: checked.ruleset, strict: opts.strict,
      configuredRules: configuredRules.map(({ rule, version, configuredSeverity, required, sources }) => ({ rule, version, configuredSeverity, required, sources })) })),
    observedCoverageSha512: checkSha512(canonicalJson(configuredRules)), findingsSha512,
    profiles: inputs.map(({ profile, sha512 }) => ({ id: profile.id, revision: profile.revision, layer: profile.layer, sha512 })),
    scope: "saved_native_model_no_links_or_edits",
  };
  const report = {
    status: blockers ? "fail" : "pass", blockers, receipt, modelChecks, ...summary,
    configuredRules: configuredRules.slice(0, 100),
    configuredRulesShown: Math.min(100, configuredRules.length),
  };
  return report;
}

export async function runCheckProfile(io: MutinyIo, opts: CheckProfileFiles & {
  readonly modelPath: string;
  readonly strict: boolean;
  readonly max: number;
}) {
  const [{ stage, inputs }, modelBytes] = await Promise.all([loadCheckProfiles(io, opts), io.readFile(opts.modelPath)]);
  const model = parseModelFile(decode(modelBytes), opts.modelPath);
  return evaluateSavedCheck(model, checkSha512(modelBytes), stage, inputs, opts);
}

/** Pin profiles by startup configuration and re-read those exact bytes before every saved-model artifact. */
export async function savedModelIssueCheck(io: MutinyIo, files: Omit<CheckProfileFiles, "stage">) {
  const basis = { ...files, stage: "issue" };
  const initial = await loadCheckProfiles(io, basis);
  if (!initial.inputs.length) throw new Error("Supply a firm or project issue profile with its exact SHA-512 digest.");
  return async (model: ModelState) => {
    try {
      const current = await loadCheckProfiles(io, basis);
      const checked = evaluateSavedCheck(model, checkSha512(canonicalJson(model)), current.stage, current.inputs, { strict: false, max: 10 });
      if (checked.status === "pass") return { status: "clear" as const };
      return { status: "blocked" as const,
        reason: `The saved-model issue check at revision ${model.revision} has ${checked.blockers} blocking result(s). No file was written.` };
    } catch {
      return { status: "blocked" as const,
        reason: "The pinned issue profiles could not be verified and run. No file was written." };
    }
  };
}
