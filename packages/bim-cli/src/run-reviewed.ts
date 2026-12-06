// SPDX-License-Identifier: Apache-2.0
import { canonicalJson } from "@permitzip/bim-kernel";
import { runScriptThroughCoreTools, type CoreToolRun } from "@permitzip/bim-mcp/examples";
import { checkSha512, evaluateSavedCheck, loadCheckProfiles, type CheckProfileFiles } from "./check-profile";
import type { MutinyIo } from "./cli";
import { modelFileText, parseModelFile } from "./model-file";

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);

function nativeOutputHash(run: CoreToolRun): string {
  const withApply = run.preview?.apply_with as { readonly args?: { readonly output_hash?: unknown } } | undefined;
  const output = withApply?.args?.output_hash;
  if (typeof output !== "string" || !output) throw new Error("The native preview did not supply an application hash.");
  return output;
}

interface Options extends CheckProfileFiles {
  readonly script: string;
  readonly model: string;
  readonly values?: Readonly<Record<string, string | number | boolean>>;
  readonly approval?: { readonly hash: string; readonly destination: string };
  readonly strict: boolean;
  readonly max: number;
}

export async function runReviewedScript(io: MutinyIo, opts: Options) {
  if (opts.stage !== "review" && opts.stage !== "issue") throw new Error("Choose review or issue for a reviewed script.");
  if (opts.approval && (!/^[a-f0-9]{128}$/.test(opts.approval.hash) || !io.writeNewFile)) {
    throw new Error("Saving requires the exact approval SHA-512 and a host that can publish only to a new file.");
  }
  const [basis, modelBytes, scriptBytes] = await Promise.all([loadCheckProfiles(io, opts), io.readFile(opts.model), io.readFile(opts.script)]);
  if (modelBytes.length > 10_000_000 || scriptBytes.length > 1_000_000) throw new Error("Use a saved model up to 10 MB and a script up to 1 MB.");
  const modelPin = checkSha512(modelBytes);
  const scriptPin = checkSha512(scriptBytes);
  const base = parseModelFile(decode(modelBytes), opts.model);
  const run = await runScriptThroughCoreTools(base, decode(scriptBytes), { repoRoot: io.repoRoot, apply: true, modelOnly: true, values: opts.values });
  if (!run.ok || run.applied?.status !== "saved" || run.preview?.status !== "previewed" ||
    run.preview.export_note !== undefined || run.preview.render_note !== undefined) {
    return {
      status: "native_check_refused" as const, nativeStage: run.stage,
      reason: run.preview?.message ?? run.applied?.message ?? run.checked.findings ?? "No native candidate was produced.",
      nothing_changed: true,
    };
  }
  if (run.model.modelId !== base.modelId || run.model.revision <= base.revision) throw new Error("The native script did not produce a new candidate revision.");
  const checks = evaluateSavedCheck(run.model, modelPin, basis.stage, basis.inputs, opts);
  const plan = {
    schema: "mutiny.reviewed-local-script/v1", modelId: base.modelId,
    baseRevision: base.revision, baseModelSha512: modelPin, scriptSha512: scriptPin,
    valuesSha512: checkSha512(canonicalJson(opts.values ?? {})), nativeOutputHash: nativeOutputHash(run),
    candidateRevision: run.model.revision, changes: run.preview.changes,
    stage: basis.stage, ruleset: checks.ruleset, strict: opts.strict, profiles: checks.receipt.profiles,
    configurationSha512: checks.receipt.configurationSha512, observedCoverageSha512: checks.receipt.observedCoverageSha512,
    nativeLintFindingsSha512: checks.receipt.findingsSha512,
    blockers: checks.blockers, findingCounts: checks.findingCounts, nativeValidationIssueCount: checks.modelChecks.total,
    requiredNotCheckedCount: checks.requiredNotCheckedCount,
  };
  if (checks.status !== "pass") {
    return { status: "review_blocked" as const, plan, findingDetails: checks.findings,
      modelIssues: checks.modelChecks.issues, requiredNotChecked: checks.requiredNotChecked, nothing_changed: true };
  }
  const hash = checkSha512(canonicalJson(plan));
  if (!opts.approval) return { status: "awaiting_approval" as const, plan, planSha512: hash, findingDetails: checks.findings, nothing_changed: true };
  if (opts.approval.hash !== hash) throw new Error("The approval does not match the freshly checked plan. Preview again.");
  // Reopen the exact inputs before publication as they can change during the native checks.
  const [endModel, endScript] = await Promise.all([io.readFile(opts.model), io.readFile(opts.script), loadCheckProfiles(io, opts)]);
  if (checkSha512(endModel) !== modelPin || checkSha512(endScript) !== scriptPin) throw new Error("The model or script changed during review. Preview again.");
  const bytes = new TextEncoder().encode(modelFileText(run.model));
  if (!await io.writeNewFile!(opts.approval.destination, bytes)) throw new Error("Destination exists. No file was replaced.");
  return { status: "saved_new_model" as const, plan, planSha512: hash, destination: opts.approval.destination, outputModelSha512: checkSha512(bytes) };
}
