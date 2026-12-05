// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { executePair, inspectPair } from "../eval-pair.mjs";
import { packageEntry } from "../package-entry.mjs";
import { prepareEntry } from "../prepare-entry.mjs";

const git = promisify(execFile);
const ids = ["data-hall-mep-routing", "data-hall-mep-routing-offset", "data-center-site-model", "eor-review-corrections",
  ...Array.from({ length: 25 }, (_, index) => `synthetic-${index}`)];
const index = `tasks_repo: google/physical-engineerings-last-exam\ntasks_revision: ${"1".repeat(40)}\ntasks:\n${ids.map((id) => `- id: ${id}\n`).join("")}`;
const json = (path, data) => writeFile(path, JSON.stringify(data));

async function committed(cwd) {
  for (const args of [["init", "-q"], ["add", "."], ["commit", "-q", "-m", "Exact source fixture"]]) {
    await git("git", ["-c", "core.autocrlf=false", "-c", "commit.gpgsign=false", ...args], { cwd });
  }
}

test("package gates paired receipts and uses only the organizer artifact command before sealing an isolated clone", async (t) => {
  for (const [key, value] of Object.entries({ GIT_AUTHOR_NAME: "Test Control", GIT_COMMITTER_NAME: "Test Control",
    GIT_AUTHOR_EMAIL: "synthetic@example.test", GIT_COMMITTER_EMAIL: "synthetic@example.test" })) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
  }
  const prefix = join(await realpath(tmpdir()), "ple-package-");
  const root = await mkdtemp(prefix);
  t.after(async () => { if ((await realpath(root)).startsWith(prefix)) await rm(root, { recursive: true, force: true, maxRetries: 5 }); });
  const sources = { organizer: join(root, "org"), baseline: join(root, "baseline"), mutiny: join(root, "mutiny") };
  await mkdir(join(sources.organizer, "eval"), { recursive: true });
  await writeFile(join(sources.organizer, "eval", "dev_set.yaml"), index);
  await Promise.all([prepareEntry({ output: sources.baseline, mode: "baseline" }), prepareEntry({ output: sources.mutiny, mode: "mutiny" }), committed(sources.organizer)]);
  await Promise.all([committed(sources.baseline), committed(sources.mutiny)]);
  const servedRevision = "2".repeat(40);
  const { plan } = await inspectPair({ ...sources, mode: "full", judge: "example-judge", servedRevision });
  const planPath = join(root, "plan.json"), envPath = join(root, "controls.env"), pairedRun = join(root, "run");
  await json(planPath, plan);
  await writeFile(envPath, "# synthetic settings, no provider\n");
  const produceFixture = (warning = false) => async (cwd, args) => {
    assert.equal(cwd, sources.organizer);
    const path = args.at(-1), arm = basename(path), name = `mutiny-ple-${arm}`;
    const harness = { tree: "a".repeat(64), name, model_api: plan.model, commit: plan.entries[arm], dirty: false };
    const dev_set = "b".repeat(64), capture = join(path, "artifacts");
    const rows = ids.map((task) => ({ task, measured: true, trial: `attempt/${task}`, reward: 0.3, run: arm, ended: "ok" }));
    await mkdir(capture, { recursive: true });
    await writeFile(join(capture, ".gitattributes"), "* -text -filter -ident -working-tree-encoding\n");
    await writeFile(join(path, "unpublished-control.txt"), "not copied\n");
    for (const id of ids) {
      await mkdir(join(capture, id));
      await writeFile(join(capture, id, "final_message.md"), "synthetic local control\r\n");
    }
    await json(join(capture, "manifest.json"), { format: 1, dev_set, harness, tasks: Object.fromEntries(rows.map((row) => [row.task, {
      run: row.run, trial: row.task, reward: row.reward, ended: row.ended, dev_set, tree: harness.tree,
    }])) });
    await json(join(path, "export.json"), { harness, dev_set, rows });
    await json(join(path, "results.json"), { submission: name, model: plan.model, judge_model: plan.judge, tasks_repo: plan.dataset.repo,
      tasks_revision: plan.dataset.revision, tasks: rows.map((row) => ({ id: row.task, score: row.reward, measured: row.measured, trial: row.trial })) });
    return warning && arm === "mutiny" ? 1 : 0;
  };
  const starting = { taskCount: 29, publishedTrees: "sha256:" + "c".repeat(64) };
  const run = (output, warning = false) => executePair({ ...sources, planPath, envPath, output, execute: produceFixture(warning),
    preflight: async () => ({ ...starting, stagedInputs: null }), postflight: async () => ({ ...starting, stagedInputs: "sha256:" + "d".repeat(64) }) });
  const pair = await run(pairedRun);
  assert.match(pair.artifactManifestDigests.mutiny, /^sha256:[a-f0-9]{64}$/u);
  const context = { ...sources, arm: "mutiny", pairedRun, planPath };
  const reviewResult = { format: 1, accepted: true, absent: false, unreadable: false, root: "artifacts", problems: [],
    provenance: { manifest: "ok", dev_set: "same", harness: "same", edited: [] },
    tasks: ids.map((id) => ({ id, status: "ok", edited: false, problems: [] })),
  };
  const calls = [];
  const reviewer = (act) => async (cwd, args) => {
    assert.equal(cwd, sources.organizer);
    calls.push(args.slice(1));
    if (args[1] === "--from") {
      assert.equal(args[2], join(pairedRun, "mutiny", "artifacts"));
      await cp(args[2], join(args[0], "artifacts"), { recursive: true, errorOnExist: true });
    }
    return act?.(args) ?? reviewResult;
  };
  const pilot = join(root, "pilot.json");
  await json(pilot, { ...plan, mode: "pilot" });
  await assert.rejects(packageEntry({ ...context, planPath: pilot, output: join(root, "pilot"), review: reviewer() }), /full 29-task plan/u);
  const warning = join(root, "capture-warning");
  await run(warning, true);
  await assert.rejects(packageEntry({ ...context, pairedRun: warning, output: join(root, "warning"), review: reviewer() }), /No partial or warning exit/u);
  await assert.rejects(packageEntry({ ...context, output: join(pairedRun, "new-package"), review: reviewer() }), /separate/u);
  const results = join(pairedRun, "baseline", "results.json"), original = await readFile(results);
  await writeFile(results, original.toString("utf8") + "\n");
  await assert.rejects(packageEntry({ ...context, output: join(root, "edited-score"), review: reviewer() }), /changed after the paired run/u);
  await writeFile(results, original);
  const capture = join(pairedRun, "mutiny", "artifacts", "manifest.json"), manifestBefore = await readFile(capture);
  await writeFile(capture, manifestBefore.toString("utf8") + "\n");
  await assert.rejects(packageEntry({ ...context, output: join(root, "edited-manifest"), review: reviewer() }), /changed after the run/u);
  await writeFile(capture, manifestBefore);
  assert.deepEqual(calls, []);

  const incomplete = join(root, "incomplete");
  await assert.rejects(packageEntry({ ...context, output: incomplete, review: reviewer(() => ({ ...reviewResult, tasks: reviewResult.tasks.slice(1) })) }), /29 usable/u);
  assert.deepEqual(await readdir(incomplete), ["entry"]);
  const bytesChanged = join(root, "filtered");
  await assert.rejects(packageEntry({ ...context, output: bytesChanged, review: async (cwd, args) => {
    const result = await reviewer()(cwd, args);
    await writeFile(join(args[0], "artifacts", ".gitattributes"), "* text eol=lf\n");
    return result;
  } }), /filter changed artifact bytes/u);
  assert.deepEqual(await readdir(bytesChanged), ["entry"]);
  const reviewFailure = join(root, "second-review-refused");
  await assert.rejects(packageEntry({ ...context, output: reviewFailure, review: reviewer((args) =>
    args[1] === "--json" ? { ...reviewResult, accepted: false } : reviewResult) }), /29 usable/u);
  assert.deepEqual(await readdir(reviewFailure), ["entry"]);

  const output = join(root, "bundle");
  const receipt = await packageEntry({ ...context, output, review: reviewer() });
  assert.equal(receipt.taskCount, 29);
  assert.equal(receipt.sourceEntry, plan.entries.mutiny);
  assert.equal(receipt.captureManifestDigest, pair.artifactManifestDigests.mutiny);
  assert.match(receipt.readyEntry, /^[a-f0-9]{40}$/u);
  assert(!JSON.stringify(receipt).includes(root));
  assert.deepEqual(await readdir(output), ["entry", "package-receipt.json"]);
  const cwd = join(output, "entry");
  assert.match((await git("git", ["show", "-s", "--format=%B"], { cwd })).stdout, /Signed-off-by: Test Control/u);
  assert.equal((await git("git", ["remote"], { cwd })).stdout, "");
  assert.equal(await readFile(join(cwd, "artifacts", ids[0], "final_message.md"), "utf8"), "synthetic local control\r\n");
  assert.deepEqual(await readFile(capture), manifestBefore);
  assert.deepEqual((await inspectPair({ ...sources, mode: "full", judge: plan.judge, servedRevision })).plan, plan);
});
