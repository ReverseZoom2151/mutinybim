// SPDX-License-Identifier: Apache-2.0
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { compareRuns, ratesFor } from "./compare-runs.mjs";
import { ENTRY_SOURCE_FILES } from "./prepare-entry.mjs";
import { collectRunDiagnostics } from "./run-diagnostics.mjs";

const git = promisify(execFile);
const digest = (data) => `sha256:${createHash("sha256").update(data).digest("hex")}`;
const receiptDigest = /^sha256:[0-9a-f]{64}$/u;
const commit = /^[0-9a-f]{40}$/u;
const slug = /^[a-z0-9][a-z0-9_-]{0,100}$/u;
const dataset = "google/physical-engineerings-last-exam";
const arms = ["baseline", "mutiny"];
const files = [...ENTRY_SOURCE_FILES, ".gitattributes", "submission.yaml"].sort();
const privateCopy = (path, row) => writeFile(path, JSON.stringify(row, null, 2) + "\n", { flag: "wx", mode: 0o600 });
const PILOT = ["data-hall-mep-routing", "data-hall-mep-routing-offset", "data-center-site-model", "eor-review-corrections"];
const SMOKE = "data-center-site-model";

function requireThat(fact, message) { if (!fact) throw new Error(message); }

async function gitText(cwd, ...arguments_) {
  const { stdout } = await git("git", arguments_, { cwd, encoding: "utf8", windowsHide: true });
  return stdout.trim();
}

async function cleanRepository(directory) {
  const root = await realpath(directory), top = await gitText(root, "rev-parse", "--show-toplevel");
  requireThat(await realpath(top) === root, "Use a separate repository root for each entry and for the organizer.");
  requireThat(await gitText(root, "status", "--porcelain", "--untracked-files=all") === "", "The organizer and two entry trees must be clean and committed.");
  const revision = await gitText(root, "rev-parse", "HEAD");
  requireThat(commit.test(revision), "Expected a committed repository.");
  return { root, revision };
}

/** Read the explicitly published cohort headers and task ids, not graders, task files or answers. */
export function selection(text, mode) {
  requireThat(["smoke", "pilot", "full"].includes(mode), "Choose smoke, pilot or full.");
  const repo = /^tasks_repo:\s*([^\s#]+)\s*$/mu.exec(text)?.[1];
  const revision = /^tasks_revision:\s*([0-9a-f]{40})\s*$/mu.exec(text)?.[1];
  const ids = [...text.matchAll(/^- id:[ \t]*([a-z0-9][a-z0-9_-]*)[ \t]*\r?$/gmu)].map((match) => match[1]);
  requireThat(repo === dataset && revision && ids.length === 29 && new Set(ids).size === ids.length && PILOT.every((id) => ids.includes(id)),
    "The selected organizer revision does not define the expected pinned 29-case PLE development cohort.");
  return { repo, revision, tasks: mode === "smoke" ? [SMOKE] : mode === "pilot" ? [...PILOT] : ids };
}

async function readEntry(root, mode) {
  const entry = await cleanRepository(root);
  const names = (await gitText(entry.root, "ls-files", "-z")).split("\u0000").filter(Boolean).sort();
  requireThat(JSON.stringify(names) === JSON.stringify(files), "Generate both exact entry trees with prepare-entry. Keep results and credentials elsewhere.");
  const bytes = new Map(await Promise.all(files.map(async (name) => {
    const path = join(entry.root, name);
    requireThat((await lstat(path)).isFile(), "Only ordinary committed harness source files are allowed in the entry.");
    return [name, await readFile(path)];
  })));
  const manifest = bytes.get("submission.yaml").toString("utf8");
  const model = /^model_api: (google-cloud\/[a-z0-9.-]+)$/mu.exec(manifest)?.[1];
  const pin = /^  MUTINY_REVISION: "([a-f0-9]{40})"$/mu.exec(manifest)?.[1];
  requireThat(model && pin && manifest.includes(`name: mutiny-ple-${mode}\n`) && manifest.includes(`  MUTINY_MODE: "${mode}"\n`) &&
    manifest.includes(`install: bash {src}/install.sh {src} ${pin}\n`), "The two manifests must use the generated entry names, modes and pin.");
  return { entry, bytes, manifest, model, pin };
}

/** Immutable plan, with no hosts or credentials written into its metadata. */
export async function inspectPair({ organizer, baseline, mutiny, mode, judge, servedRevision }) {
  requireThat(slug.test(judge ?? ""), "Name the intended judge explicitly.");
  requireThat(servedRevision === undefined || (typeof servedRevision === "string" && commit.test(servedRevision)),
    "An explicit served dataset revision must be a full lowercase commit SHA.");
  const [runner, a, b] = await Promise.all([cleanRepository(organizer), readEntry(baseline, "baseline"), readEntry(mutiny, "mutiny")]);
  requireThat(new Set([runner.root, a.entry.root, b.entry.root]).size === 3, "Use separate source trees.");
  for (const file of files) {
    if (file !== "submission.yaml") requireThat(a.bytes.get(file).equals(b.bytes.get(file)), `The paired sources differ beyond the mode: ${file}.`);
  }
  requireThat(a.manifest.replace("name: mutiny-ple-baseline\n", "name: mutiny-ple-mutiny\n").replace('MUTINY_MODE: "baseline"', 'MUTINY_MODE: "mutiny"') === b.manifest &&
    a.model === b.model && a.pin === b.pin, "Both arms must share every manifest option except the generated mode and name.");
  const published = await readFile(join(runner.root, "eval", "dev_set.yaml"), "utf8");
  const cohort = selection(published, mode);
  const revision = servedRevision ?? cohort.revision;
  return {
    plan: {
      schema: "mutiny-ple-plan/v1", mode, organizerRevision: runner.revision, devSpec: digest(published), mutinyRevision: a.pin,
      dataset: { repo: cohort.repo, revision, ...(revision === cohort.revision ? {} : { publishedRevision: cohort.revision }) },
      taskIds: cohort.tasks, model: a.model, judge, trials: 1, attempts: mode === "smoke" ? 1 : 3,
      entries: { baseline: a.entry.revision, mutiny: b.entry.revision },
    },
    roots: { organizer: runner.root, baseline: a.entry.root, mutiny: b.entry.root },
  };
}

function inside(root, file) {
  const tail = relative(root, file);
  return !tail || (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`));
}

export function assertResults(plan, arm, result) {
  const names = Array.isArray(result.tasks) ? result.tasks.map(({ id }) => id) : null;
  requireThat(result.submission === `mutiny-ple-${arm}` && result.model === plan.model && result.judge_model === plan.judge && result.tasks_repo === plan.dataset.repo &&
    result.tasks_revision === plan.dataset.revision && Array.isArray(names) && names.length === plan.taskIds.length &&
    JSON.stringify([...names].sort()) === JSON.stringify([...plan.taskIds].sort()),
    "The official results do not match the model, judge, dataset revision and exact task IDs in the plan. No comparison was written.");
}

async function capturedManifestDigest(run) {
  const folder = join(run, "artifacts"), manifest = join(folder, "manifest.json");
  const info = await lstat(manifest).catch((error) => { if (error.code === "ENOENT") return null; throw error; });
  if (!info?.isFile() || info.size > 4 * 1024 * 1024 || !(await lstat(folder)).isDirectory()) return null;
  return digest(await readFile(manifest));
}

function official(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = spawn("uv", ["run", "python", "eval/run.py", ...args], { cwd, stdio: "inherit", windowsHide: true });
    child.once("error", reject);
    // The pinned runner's report returns 1 for unmeasured tasks or artifact capture issues.
    // Its exact run receipts still have to validate below before we retain any results.
    child.once("exit", (code) => code === 0 || code === 1 ? resolve(code) : reject(new Error(`The organizer runner stopped with exit ${code ?? "signal"}.`)));
  });
}

async function officialInputCheck(cwd, phase, path, plan) {
  requireThat(process.platform !== "win32", "Run the pinned organizer in Linux or WSL.");
  const helper = fileURLToPath(new URL("./starting-inputs.py", import.meta.url));
  // Keep the organizer checkout on Python's import path, not this adapter.
  const program = "import runpy, sys; runpy.run_path(sys.argv.pop(1), run_name='__main__')";
  try {
    const { stdout } = await git("uv", ["run", "python", "-c", program, helper, phase, JSON.stringify(plan), path],
      { cwd, encoding: "utf8", maxBuffer: 64 * 1024, windowsHide: true });
    return JSON.parse(stdout);
  } catch (error) {
    const reason = {
      2: "Configure the authorized model proxy.",
      3: "The configured judge does not match the pair plan.",
      4: "The served dataset revision does not match the pair plan.",
      5: "The selected task IDs and hashes do not match the published organizer index.",
      6: "The organizer could not obtain the selected authorized development files.",
      7: "A local task folder does not match its published content digest.",
      8: "The organizer's staged instruction or environment is missing, linked or altered.",
    }[error.code];
    throw new Error((reason ?? "The organizer could not verify its exact task inputs.") +
      (phase === "before" ? " No trial started for this arm." : " The official run was kept, but the pair was not reported as verified."));
  }
}

const officialPreflight = (cwd, env, plan) => officialInputCheck(cwd, "before", env, plan);
const officialPostflight = (cwd, run, plan) => officialInputCheck(cwd, "after", run, plan);
const validateInputReceipt = (value, count, before) => value?.taskCount === count &&
  receiptDigest.test(value.publishedTrees ?? "") && (before ? value.stagedInputs === null : receiptDigest.test(value.stagedInputs ?? ""));

/** Run independently in separate directories and stop rather than pairing drifted results. */
export async function executePair({ planPath, organizer, baseline, mutiny, envPath, output, ratesPath, armOrder = arms, execute = official,
  preflight = officialPreflight, postflight = officialPostflight }) {
  requireThat(Array.isArray(armOrder) && armOrder.length === 2 && armOrder.includes("baseline") && armOrder.includes("mutiny"),
    "A paired run needs exactly one start for each arm.");
  const planned = JSON.parse(await readFile(planPath, "utf8"));
  const inputs = { organizer, baseline, mutiny, mode: planned.mode, judge: planned.judge, servedRevision: planned.dataset?.revision };
  const { plan, roots } = await inspectPair(inputs);
  requireThat(JSON.stringify(planned) === JSON.stringify(plan), "The planned sources or settings changed. Make a new pair plan before running.");
  const env = await realpath(envPath);
  const out = join(await realpath(dirname(resolve(output))), basename(resolve(output)));
  requireThat((await lstat(env)).isFile() && !Object.values(roots).some((root) => inside(root, env) || inside(root, out)),
    "Keep the env file and fresh private run directory outside all three source trees.");
  let rateBytes;
  if (ratesPath) {
    const rateFile = await realpath(ratesPath);
    const info = await lstat(rateFile);
    requireThat(info.isFile() && !Object.values(roots).some((root) => inside(root, rateFile)) && info.size < 100_000,
      "Keep a bounded rate card outside all three source trees.");
    rateBytes = await readFile(rateFile);
  }
  const rateCard = rateBytes ? JSON.parse(rateBytes) : undefined;
  ratesFor(rateCard, plan.model);
  await mkdir(out, { mode: 0o700 });
  const environmentBytes = digest(await readFile(env));
  const results = new Map();
  for (const arm of armOrder) {
    const current = await inspectPair(inputs);
    requireThat(JSON.stringify(current.plan) === JSON.stringify(plan), "An entry or the organizer changed between planned runs.");
    requireThat(digest(await readFile(env)) === environmentBytes, "The private evaluator settings changed between planned runs.");
    const source = await preflight(roots.organizer, env, plan) ?? null;
    requireThat(source === null ? preflight !== officialPreflight : validateInputReceipt(source, plan.taskIds.length, true),
      "The organizer did not verify the exact published starting inputs.");
    if (results.size) {
      const previous = results.values().next().value.startingInputs;
      requireThat((previous?.publishedTrees ?? null) === (source?.publishedTrees ?? null),
        "The verified starting task trees changed between arms.");
    }
    const path = join(out, arm);
    const organizerExit = await execute(roots.organizer, [roots[arm], "--env-file", env, "--tasks", plan.taskIds.join(","), "--trials", String(plan.trials),
      "--attempts", String(plan.attempts), "--no-export", "--out", path]) ?? 0;
    requireThat(organizerExit === 0 || organizerExit === 1, "The organizer did not finish with a known reporting exit.");
    const summaryPath = join(path, "results.json");
    const bytes = await readFile(summaryPath);
    requireThat(digest(await readFile(env)) === environmentBytes, "The private evaluator settings changed during a trial.");
    const result = JSON.parse(bytes);
    assertResults(plan, arm, result);
    const exportBytes = await readFile(join(path, "export.json"));
    const exportRecord = JSON.parse(exportBytes);
    requireThat(exportRecord.harness?.commit === plan.entries[arm] && exportRecord.harness?.dirty === false &&
      exportRecord.harness?.name === result.submission && exportRecord.harness?.model_api === plan.model &&
      /^[0-9a-f]{64}$/u.test(exportRecord.dev_set ?? ""), "The organizer export receipt does not identify this exact clean entry.");
    const startingInputs = source === null ? null : await postflight(roots.organizer, path, plan);
    if (source !== null) {
      requireThat(validateInputReceipt(startingInputs, plan.taskIds.length, false) && startingInputs.publishedTrees === source.publishedTrees,
        "The published or staged task inputs could not be verified after the organizer ran. Exact run outputs were kept.");
    }
    const diagnostics = await collectRunDiagnostics(summaryPath, result);
    results.set(arm, { result, diagnostics, organizerExit, digest: digest(bytes), exportDigest: digest(exportBytes), organizerDevSet: exportRecord.dev_set,
      manifestDigest: await capturedManifestDigest(path), startingInputs });
  }
  const a = results.get("baseline"), b = results.get("mutiny");
  requireThat(a.organizerDevSet === b.organizerDevSet, "The organizer export receipts used different cohort specs.");
  requireThat((a.startingInputs?.stagedInputs ?? null) === (b.startingInputs?.stagedInputs ?? null),
    "The organizer staged different starting materials or agent settings across arms. Exact run outputs were kept.");
  const comparison = { ...compareRuns(a.result, b.result, rateCard,
    { baseline: a.diagnostics, mutiny: b.diagnostics }), plan, armOrder: [...armOrder],
    organizerDevSet: a.organizerDevSet,
    startingInputs: a.startingInputs ? { taskCount: a.startingInputs.taskCount, publishedTrees: a.startingInputs.publishedTrees,
      stagedInputs: a.startingInputs.stagedInputs } : null,
    organizerExit: { baseline: a.organizerExit, mutiny: b.organizerExit },
    rateCardDigest: rateBytes ? digest(rateBytes) : null,
    sourceDigests: { baseline: a.digest, mutiny: b.digest },
    exportDigests: { baseline: a.exportDigest, mutiny: b.exportDigest },
    artifactManifestDigests: { baseline: a.manifestDigest, mutiny: b.manifestDigest } };
  await privateCopy(join(out, "paired.json"), comparison);
  return comparison;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , command, ...args] = process.argv;
  if (command === "plan" && (args.length === 6 || args.length === 7)) {
    const [target, organizer, baseline, mutiny, mode, judge, servedRevision] = args;
    const { plan } = await inspectPair({ organizer, baseline, mutiny, mode, judge, servedRevision });
    await privateCopy(target, plan);
    process.stdout.write(`Plan pinned for ${plan.taskIds.length} pairs. No tasks ran.\n`);
  } else if (command === "run" && (args.length === 6 || args.length === 7)) {
    const [planPath, organizer, baseline, mutiny, envPath, output, ratesPath] = args;
    const report = await executePair({ planPath, organizer, baseline, mutiny, envPath, output, ratesPath });
    process.stdout.write(`Measured ${report.measuredPairs} / ${report.matchedTotal} pairs.\n`);
    if (!report.complete || Object.values(report.organizerExit).some((code) => code !== 0)) process.exitCode = 2;
  } else {
    throw new Error("Usage: eval-pair.mjs plan <new-plan.json> <organizer> <baseline> <mutiny> <smoke|pilot|full> <judge> [served-dataset-sha]\n" +
      "       eval-pair.mjs run <plan.json> <organizer> <baseline> <mutiny> <private.env> <new-private-run-directory> [usd-rates.json]");
  }
}
