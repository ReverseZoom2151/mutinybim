// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { canonicalJson } from "@permitzip/bim-kernel";
import { CHECK_PROFILE_STAGES, evaluateCheckProfiles, parseCheckProfile, type CheckProfileStage } from "@permitzip/bim-lint";
import { validationIssues } from "@permitzip/bim-sync";
import type { MutinyIo } from "./cli";
import { parseModelFile } from "./model-file";

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const sha512 = (bytes: Uint8Array | string) => createHash("sha512").update(bytes).digest("hex");

export async function runCheckProfile(io: MutinyIo, opts: {
  readonly stage: string;
  readonly modelPath: string;
  readonly firm?: string;
  readonly firmHash?: string;
  readonly project?: string;
  readonly projectHash?: string;
  readonly strict: boolean;
  readonly max: number;
}) {
  if (!(CHECK_PROFILE_STAGES as readonly string[]).includes(opts.stage)) throw new Error("Choose the author, review or issue check stage.");
  const stage = opts.stage as CheckProfileStage;
  async function open(path: string | undefined, pin: string | undefined, layer: "firm" | "project") {
    if (!path && !pin) return null;
    if (!path || !pin || !/^[a-f0-9]{128}$/.test(pin)) throw new Error("Supply the " + layer + " profile and its exact SHA-512 digest.");
    const bytes = await io.readFile(path);
    if (bytes.length > 32_000) throw new Error("The " + layer + " check profile exceeds 32 KB.");
    if (sha512(bytes) !== pin) throw new Error("The " + layer + " check profile bytes do not match the SHA-512 digest.");
    const profile = parseCheckProfile(JSON.parse(decode(bytes)));
    if (profile.layer !== layer) throw new Error("The " + layer + " input is not a " + layer + " profile.");
    return { profile, sha512: pin };
  }
  const [firm, project, modelBytes] = await Promise.all([
    open(opts.firm, opts.firmHash, "firm"), open(opts.project, opts.projectHash, "project"), io.readFile(opts.modelPath),
  ]);
  const inputs = [firm, project].filter((row) => row !== null);
  const model = parseModelFile(decode(modelBytes), opts.modelPath);
  const checked = evaluateCheckProfiles(model, stage, inputs.map((row) => row.profile), opts.max);
  const modelChecks = validationIssues(model, Math.min(100, opts.max));
  const blockers = checked.findingCounts.error + (opts.strict ? checked.findingCounts.warning : 0) +
    modelChecks.total + checked.requiredNotCheckedCount;
  const { configuredRules, ...summary } = checked;
  const receipt = {
    schema: "mutiny.saved-check-receipt/v1", modelId: model.modelId, revision: model.revision, modelSha512: sha512(modelBytes),
    stage, ruleset: checked.ruleset, strict: opts.strict, configuredRuleCount: configuredRules.length,
    configurationSha512: sha512(canonicalJson({ stage, ruleset: checked.ruleset, strict: opts.strict,
      configuredRules: configuredRules.map(({ rule, version, configuredSeverity, required, sources }) => ({ rule, version, configuredSeverity, required, sources })) })),
    observedCoverageSha512: sha512(canonicalJson(configuredRules)),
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
