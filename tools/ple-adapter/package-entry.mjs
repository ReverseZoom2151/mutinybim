// SPDX-License-Identifier: Apache-2.0
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { compareRuns } from "./compare-runs.mjs";
import { assertResults, inspectPair } from "./eval-pair.mjs";

const exec = promisify(execFile);
const digest = (data) => `sha256:${createHash("sha256").update(data).digest("hex")}`;
const sha256 = /^[0-9a-f]{64}$/u;
const arms = ["baseline", "mutiny"];
const MAX_METADATA = 16 * 1024 * 1024;
const MAX_MANIFEST = 4 * 1024 * 1024;

function need(fact, message) { if (!fact) throw new Error(message); }
function inside(root, file) {
  const tail = relative(root, file);
  return !tail || (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`));
}
function sameIds(a, b) { return Array.isArray(a) && isDeepStrictEqual([...a].sort(), [...b].sort()); }
async function git(cwd, ...args) {
  const { stdout } = await exec("git", args, { cwd, encoding: "utf8", maxBuffer: MAX_METADATA, windowsHide: true });
  return stdout;
}
async function folder(directory) {
  need((await lstat(directory)).isDirectory(), "Expected an ordinary, non-linked directory for run evidence.");
  return directory;
}
async function metadata(path, limit = MAX_METADATA) {
  const info = await lstat(path);
  need(info.isFile() && info.size <= limit, "Expected bounded, ordinary organizer metadata.");
  const bytes = await readFile(path);
  return { data: JSON.parse(bytes), digest: digest(bytes) };
}
function harnessMatches(harness, plan, arm) {
  return harness?.dirty === false && harness.commit === plan.entries[arm] && harness.name === `mutiny-ple-${arm}` &&
    harness.model_api === plan.model && sha256.test(harness.tree ?? "");
}

async function officialArtifacts(cwd, args) {
  need(process.platform !== "win32", "Run the pinned organizer kit in Linux or WSL. Its artifact CLI does not start on native Windows.");
  try {
    // Review operates on the recorded development run without HF, a model or a judge.
    const env = Object.fromEntries(Object.entries(process.env)
      .filter(([key]) => !/^(?:HF_TOKEN|HUGGING_FACE_HUB_TOKEN|MODEL_PROXY_.*|.*API_KEY|JUDGE_.*|KAGGLE_.*)$/iu.test(key)));
    const { stdout } = await exec("uv", ["run", "--offline", "--frozen", "python", "-m", "kit", "artifacts", ...args],
      { cwd, env, encoding: "utf8", maxBuffer: MAX_METADATA, windowsHide: true });
    return JSON.parse(stdout);
  } catch {
    throw new Error("The pinned organizer kit could not import or review the captured artifacts offline. No ready receipt was written.");
  }
}

function assertReview(review, plan) {
  need(review?.format === 1 && review.accepted === true && review.absent === false && review.unreadable === false &&
    review.root === "artifacts" && review.problems?.length === 0 &&
    review.provenance?.manifest === "ok" && review.provenance?.dev_set === "same" && review.provenance?.harness === "same" &&
    review.provenance.edited?.length === 0 &&
    sameIds(review.tasks?.map(({ id }) => id), plan.taskIds) && review.tasks.every(({ status, edited, problems }) => status === "ok" && edited === false && problems?.length === 0),
  "Organizer review did not accept all 29 usable, unedited task captures from this exact harness and development set.");
}

async function verifyCapturedRun(plan, paired, runs, arm) {
  const resultRecords = await Promise.all(arms.map(async (mode) => {
    const run = await folder(join(runs, mode));
    const [result, record] = await Promise.all([metadata(join(run, "results.json")), metadata(join(run, "export.json"))]);
    assertResults(plan, mode, result.data);
    need(result.digest === paired.sourceDigests?.[mode] && record.digest === paired.exportDigests?.[mode],
      "A results or export receipt changed after the paired run.");
    need(harnessMatches(record.data.harness, plan, mode) && sha256.test(paired.organizerDevSet ?? "") &&
      record.data.dev_set === paired.organizerDevSet, "The export receipt does not identify this exact clean harness and development set.");
    need(sameIds(record.data.rows?.map(({ task }) => task), plan.taskIds) &&
      record.data.rows.every(({ measured, trial, run: label }) => measured === true && typeof trial === "string" && trial && label === mode),
    "The export receipt must account for every measured task in this exact arm.");
    return { run, result, record };
  }));
  const compared = compareRuns(...resultRecords.map(({ result }) => result.data));
  need(compared.complete && compared.matchedTotal === 29, "Packaging requires both exact 29-task arms to be fully measured.");
  const selected = resultRecords[arms.indexOf(arm)];
  const capture = await folder(join(selected.run, "artifacts"));
  const manifest = await metadata(join(capture, "manifest.json"), MAX_MANIFEST);
  const { tasks, harness, dev_set: devSet, format } = manifest.data;
  const recorded = new Map(selected.record.data.rows.map((row) => [row.task, row]));
  const scored = new Map(selected.result.data.tasks.map((row) => [row.id, row]));
  need(manifest.digest === paired.artifactManifestDigests?.[arm], "The captured artifact manifest is missing from the paired receipt or changed after the run.");
  need(format === 1 && devSet === paired.organizerDevSet && isDeepStrictEqual(harness, selected.record.data.harness) &&
    sameIds(Object.keys(tasks ?? {}), plan.taskIds) && plan.taskIds.every((id) => {
      const task = tasks[id], row = recorded.get(id), result = scored.get(id);
      return result.trial === row.trial && task.run === row.run && task.trial === row.trial.split(/[\\/]/u).at(-1) &&
        task.tree === harness.tree && task.dev_set === devSet && task.reward === row.reward && row.reward === result.score &&
        task.ended === row.ended;
    }), "The captured tasks do not match the recorded trials, scores and artifact provenance.");
  for (const id of plan.taskIds) await folder(join(capture, id));
  return { capture, manifest };
}

async function verifyStage(entry) {
  const files = (await git(entry, "diff", "--cached", "--name-only", "-z", "--")).split("\0").filter(Boolean);
  need(files.includes("artifacts/manifest.json") && files.every((name) => name.startsWith("artifacts/")) &&
    !(await git(entry, "ls-files", "--others", "-z")) && !(await git(entry, "diff", "--name-only", "-z", "--")),
  "The package must contain only the organizer's artifact changes, with no loose or skipped paths.");
  // Verify Git sealed the exact bytes, independent of filters or line-ending settings.
  const changed = new Set(files);
  for (const row of (await git(entry, "ls-files", "--stage", "-z", "--", "artifacts")).split("\0").filter(Boolean)) {
    const match = /^(100644|100755) ([0-9a-f]{40}) 0\t([\s\S]+)$/u.exec(row);
    need(match && changed.delete(match[3]), "Only ordinary staged artifact files are allowed.");
    const path = join(entry, match[3]), info = await lstat(path);
    need(info.isFile(), "Only ordinary staged artifact files are allowed.");
    const blob = createHash("sha1").update(`blob ${info.size}\0`);
    for await (const chunk of createReadStream(path)) blob.update(chunk);
    need(blob.digest("hex") === match[2], "A Git filter changed artifact bytes. No ready receipt was written.");
  }
  need(changed.size === 0, "One or more captured artifacts could not be sealed.");
  return files.length;
}

/** Package exactly one explicitly selected arm. The operator owns the private run and both entry trees. */
export async function packageEntry({ planPath, organizer, baseline, mutiny, pairedRun, arm, output, review = officialArtifacts }) {
  need(arms.includes(arm), "Explicitly select one arm to package: baseline or mutiny.");
  const { data: savedPlan, digest: planDigest } = await metadata(await realpath(planPath));
  need(savedPlan.mode === "full", "Only the full 29-task plan can be packaged.");
  const sources = { organizer, baseline, mutiny, mode: "full", judge: savedPlan.judge, servedRevision: savedPlan.dataset?.revision };
  const { plan, roots } = await inspectPair(sources);
  need(isDeepStrictEqual(plan, savedPlan), "The pinned organizer, harnesses or study plan changed.");
  const runs = await realpath(pairedRun), out = join(await realpath(dirname(resolve(output))), basename(resolve(output)));
  need(!Object.values(roots).some((root) => inside(root, runs) || inside(root, out) || inside(runs, root)) && !inside(runs, out) && !inside(out, runs),
    "Keep the paired run and fresh private package separate from each other and from all source repositories.");
  const { data: paired, digest: pairedDigest } = await metadata(join(runs, "paired.json"));
  need(paired.schema === "mutiny-ple-pairs/v1" && isDeepStrictEqual(paired.plan, plan) && paired.complete === true &&
    paired.matchedTotal === 29 && paired.measuredPairs === 29 && arms.every((mode) => paired.organizerExit?.[mode] === 0),
  "Package one intact full paired round with both organizer runs successful. No partial or warning exit is eligible.");
  need(paired.startingInputs?.taskCount === 29 && [paired.startingInputs?.publishedTrees, paired.startingInputs?.stagedInputs]
    .every((value) => typeof value === "string" && value.startsWith("sha256:") && sha256.test(value.slice(7))),
  "The paired run lacks matching published and staged starting-input evidence.");
  const { capture, manifest } = await verifyCapturedRun(plan, paired, runs, arm);

  await mkdir(out, { mode: 0o700 });
  const entry = join(out, "entry");
  await git(out, "clone", "--no-hardlinks", "--no-checkout", "--", roots[arm], entry);
  await git(entry, "remote", "remove", "origin");
  await git(entry, "checkout", "--detach", plan.entries[arm]);
  // Using the complete capture directory prevents the kit from filling missing tasks in the original run.
  assertReview(await review(roots.organizer, [entry, "--from", capture, "--json"]), plan);
  const bundled = await metadata(join(entry, "artifacts", "manifest.json"), MAX_MANIFEST);
  need(bundled.data.format === manifest.data.format && bundled.data.dev_set === manifest.data.dev_set &&
    isDeepStrictEqual(bundled.data.harness, manifest.data.harness) && isDeepStrictEqual(bundled.data.tasks, manifest.data.tasks),
  "The kit did not preserve the full original capture, provenance and task records.");
  await git(entry, "add", "--", "artifacts");
  const files = await verifyStage(entry);
  await git(entry, "commit", "-s", "-m", "Package organizer-verified PLE development artifacts");
  const readyEntry = (await git(entry, "rev-parse", "HEAD")).trim();
  need((await git(entry, "rev-parse", "HEAD^")).trim() === plan.entries[arm] && (await git(entry, "remote")).trim() === "" &&
    (await git(entry, "status", "--porcelain", "--untracked-files=all")).trim() === "",
  "The resulting entry is not a clean, local-only child of the source harness.");
  assertReview(await review(roots.organizer, [entry, "--json"]), plan);
  const [unchanged, capturedAfter, bundleAfter, pairedAfter, planAfter, worktreeStatus, head] = await Promise.all([
    inspectPair(sources), verifyCapturedRun(plan, paired, runs, arm), metadata(join(entry, "artifacts", "manifest.json"), MAX_MANIFEST),
    metadata(join(runs, "paired.json")), metadata(await realpath(planPath)), git(entry, "status", "--porcelain", "--untracked-files=all"),
    git(entry, "rev-parse", "HEAD"),
  ]);
  need(isDeepStrictEqual(unchanged.plan, plan) && capturedAfter.manifest.digest === manifest.digest && bundleAfter.digest === bundled.digest &&
    pairedAfter.digest === pairedDigest && planAfter.digest === planDigest && !worktreeStatus.trim() && head.trim() === readyEntry,
    "The original sources or the verified package changed while packaging.");
  const receipt = { schema: "mutiny-ple-package/v1", state: "organizer-reviewed-local-entry", arm,
    organizerRevision: plan.organizerRevision, dataset: plan.dataset, model: plan.model, judge: plan.judge, taskCount: 29, files,
    startingInputs: { taskCount: 29, publishedTrees: paired.startingInputs.publishedTrees, stagedInputs: paired.startingInputs.stagedInputs },
    sourceEntry: plan.entries[arm], readyEntry, planDigest, pairedDigest, bundleManifestDigest: bundled.digest,
    resultDigest: paired.sourceDigests[arm], exportRecordDigest: paired.exportDigests[arm], captureManifestDigest: manifest.digest };
  await writeFile(join(out, "package-receipt.json"), JSON.stringify(receipt, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return receipt;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , planPath, organizer, baseline, mutiny, pairedRun, arm, output] = process.argv;
  need(process.argv.length === 9, "Usage: package-entry.mjs <full-plan.json> <organizer> <baseline> <mutiny> <complete-paired-round> <baseline|mutiny> <new-private-package-directory>");
  const receipt = await packageEntry({ planPath, organizer, baseline, mutiny, pairedRun, arm, output });
  process.stdout.write(`Organizer reviewed all ${receipt.taskCount} task captures. Local entry ${receipt.readyEntry}. Nothing submitted.\n`);
}
