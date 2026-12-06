// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { executePair, inspectPair, selection } from "../eval-pair.mjs";
import { contextReceipts, makeCounters } from "../diagnostics.mjs";
import { prepareEntry } from "../prepare-entry.mjs";
import { executeRepetitions, repetitionPlan, verifyRepetitions } from "../repeat-pairs.mjs";

const git = promisify(execFile);
const digest = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const ids = ["data-hall-mep-routing", "data-hall-mep-routing-offset", "data-center-site-model", "eor-review-corrections",
  ...Array.from({ length: 25 }, (_, index) => `synthetic-${index}`)];
const index = `tasks_repo: google/physical-engineerings-last-exam\ntasks_revision: ${"1".repeat(40)}\ntasks:\n${ids.map((id) => `- id: ${id}\n`).join("")}`;

async function committed(cwd) {
  await git("git", ["init", "-q"], { cwd });
  await git("git", ["-c", "core.autocrlf=false", "add", "."], { cwd });
  await git("git", ["-c", "user.name=Test Control", "-c", "user.email=synthetic@example.test", "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "Exact source fixture"], { cwd });
}

test("the smoke task and four pilot tasks are subsets of the pinned all-29 cohort", () => {
  assert.deepEqual(selection(index, "smoke").tasks, ["data-center-site-model"]);
  assert.deepEqual(selection(index, "pilot").tasks, ids.slice(0, 4));
  assert.deepEqual(selection(index, "full").tasks, ids);
  assert.throws(() => selection(index.replace("synthetic-10", "synthetic-11"), "full"), /29-case/u);
  assert.throws(() => selection(index.replace("eor-review-corrections", "some-other-case"), "pilot"), /29-case/u);
});

test("run pins both exact entries, executes the official command shape with the same scope, and stops on drift", async () => {
  const root = await mkdtemp(join(tmpdir(), "ple-paired-run-"));
  const organizer = join(root, "org"), baseline = join(root, "baseline"), mutiny = join(root, "mutiny");
  try {
    await mkdir(join(organizer, "eval"), { recursive: true });
    await writeFile(join(organizer, "eval", "dev_set.yaml"), index);
    await Promise.all([prepareEntry({ output: baseline, mode: "baseline" }), prepareEntry({ output: mutiny, mode: "mutiny" }), committed(organizer)]);
    await Promise.all([committed(baseline), committed(mutiny)]);
    const roots = { organizer, baseline, mutiny };
    const { plan } = await inspectPair({ ...roots, mode: "pilot", judge: "example-judge" });
    const planPath = join(root, "plan.json"), envPath = join(root, ".fixture-env");
    const ratesPath = join(root, "price-card.json");
    await writeFile(planPath, JSON.stringify(plan));
    await writeFile(envPath, "# placeholder only for the local test\n");
    await writeFile(ratesPath, JSON.stringify({
      model: plan.model, currency: "USD", rateDate: "2026-01-01", inputPerMillion: 3, outputPerMillion: 15,
    }));
    const starts = [];
    const source = { taskCount: 4, publishedTrees: "sha256:" + "a".repeat(64), stagedInputs: null };
    const stagedInput = "sha256:" + "b".repeat(64);
    const preflight = async (directory, preEnv, current) => {
      assert.equal(directory, organizer);
      assert.equal(preEnv, envPath);
      assert.equal(current.dataset.revision, "1".repeat(40));
      return source;
    };
    const postflight = async (cwd, run, current) => {
      assert.equal(cwd, organizer);
      assert(["baseline", "mutiny"].includes(basename(run)));
      assert.deepEqual(current.taskIds, ids.slice(0, 4));
      return { ...source, stagedInputs: stagedInput };
    };
    const fake = (drift, wrongEntry = false, inexactCapture = false, mixed = false, expected = plan) => async (cwd, args) => {
      assert.equal(cwd, organizer);
      assert.deepEqual(args.slice(1, -1), ["--env-file", envPath, "--tasks", expected.taskIds.join(","), "--trials", "1",
        "--attempts", String(expected.attempts), "--no-export", "--out"]);
      starts.push(args[0]);
      const out = args.at(-1), arm = args[0] === baseline ? "baseline" : "mutiny", secondRound = basename(dirname(out)) === "round-02";
      const score = arm === "baseline" ? 0.1 : mixed && secondRound ? 0.04 : 0.4;
      await mkdir(out);
      for (const id of expected.taskIds) {
        const perTask = makeCounters();
        perTask.modelStarted();
        perTask.modelEnded(true);
        perTask.usage({ input: 1000, output: 1000, cached: 0 });
        perTask.tool("task_verify_artifact", "ok", 1);
        perTask.context(contextReceipts([{ role: "user", content: id }], [], {
          workdir: "/app", limits: { agent_timeout_sec: mixed && secondRound && arm === "mutiny" && id === plan.taskIds[1] ? 52 : 60 },
        }, 42));
        await mkdir(join(out, "attempt", id, "agent"), { recursive: true });
        await writeFile(join(out, "attempt", id, "agent", `mutiny-ple-${arm}.txt`), "harness: " + perTask.line("completed") + "\n");
      }
      await writeFile(join(out, "results.json"), JSON.stringify({
        submission: `mutiny-ple-${arm}`, model: plan.model, judge_model: plan.judge, tasks_repo: plan.dataset.repo,
        tasks_revision: drift ? "2".repeat(40) : expected.dataset.revision,
        tasks: expected.taskIds.map((id) => {
          const absent = mixed && secondRound && arm === "mutiny" && id === plan.taskIds[0];
          return { id, score: absent ? 0 : score, measured: !absent, trial: `attempt/${id}`, tokens: { input: 1000, output: 1000 } };
        }),
      }));
      await writeFile(join(out, "export.json"), JSON.stringify({ dev_set: "0".repeat(64), harness: {
        name: `mutiny-ple-${arm}`, model_api: plan.model, commit: wrongEntry ? plan.entries.mutiny : plan.entries[arm], dirty: false,
      } }));
      return arm === "baseline" && inexactCapture ? 1 : 0;
    };
    const output = join(root, "out");
    const judged = await executePair({ ...roots, planPath, envPath, output, ratesPath, execute: fake(false), preflight, postflight });
    assert.deepEqual(starts, [baseline, mutiny]);
    assert.equal(judged.pairedMeanDelta, 0.3);
    assert.equal(judged.complete, true);
    assert.deepEqual(judged.startingInputs, { ...source, stagedInputs: stagedInput });
    assert.equal(judged.rows[0].mutiny.modelCostUsd, 0.018);
    assert.equal(judged.rows[0].mutiny.artifactSelfChecks.passed, 1);
    assert.equal(judged.resources.mutiny.completeModelCostUsd, 0.072);
    assert.match(judged.rateCardDigest, /^sha256:[a-f0-9]{64}$/u);
    assert(!JSON.stringify(judged).includes(root));
    assert.equal(JSON.parse(await readFile(join(output, "paired.json"), "utf8")).matchedTotal, 4);
    const captured = await executePair({ ...roots, planPath, envPath, output: join(root, "capture-warning"), execute: fake(false, false, true), preflight, postflight });
    assert.deepEqual(captured.organizerExit, { baseline: 1, mutiny: 0 });
    assert.equal(captured.pairedMeanDelta, 0.3);
    const studyPath = join(root, "repeat.json");
    const pinned = repetitionPlan(await readFile(planPath), 2);
    await writeFile(studyPath, JSON.stringify(pinned));
    const before = starts.length;
    const repeated = await executeRepetitions({ ...roots, studyPath, planPath, envPath, ratesPath, output: join(root, "repeated"),
      execute: fake(false, false, false, true), preflight, postflight });
    assert.deepEqual(starts.slice(before), [baseline, mutiny, mutiny, baseline]);
    assert.deepEqual(repeated.tasks[0].deltas, [0.3, null]);
    assert.deepEqual(repeated.tasks[1].deltas, [0.3, -0.06]);
    assert.equal(repeated.tasks[1].startingContextAcrossRounds, "different");
    assert.equal(repeated.tasks[2].startingContextAcrossRounds, "matched");
    assert.equal(repeated.meanDeltaOnFullyMatchedSet, null);
    assert(!JSON.stringify(repeated).includes(root));
    const intact = await executeRepetitions({ ...roots, studyPath, planPath, envPath, output: join(root, "intact"), execute: fake(false), preflight, postflight });
    assert.equal(intact.meanDeltaOnFullyMatchedSet, 0.3);
    assert.equal(intact.allContextsMatchedAndMeasured, true);
    assert.equal(intact.startingInputsAcrossRounds, "matched");
    const intactOutput = join(root, "intact");
    const reportPath = join(intactOutput, "repeated.json");
    const reportBytes = await readFile(reportPath);
    const reopen = { planPath, output: intactOutput, reportDigest: digest(reportBytes) };
    const verified = await verifyRepetitions(reopen);
    assert.deepEqual(verified, { reportDigest: reopen.reportDigest, verifiedRounds: 2, verifiedOrganizerReceipts: 8,
      allContextsMatchedAndMeasured: true, meanDeltaOnFullyMatchedSet: 0.3, organizerFinishedCleanly: true });
    const cli = fileURLToPath(new URL("../repeat-pairs.mjs", import.meta.url));
    const cliCheck = await git(process.execPath, [cli, "verify", planPath, intactOutput, reopen.reportDigest]);
    assert.deepEqual(JSON.parse(cliCheck.stdout), verified);
    const mixedOutput = join(root, "repeated");
    const mixedVerified = await verifyRepetitions({ ...reopen, output: mixedOutput,
      reportDigest: digest(await readFile(join(mixedOutput, "repeated.json"))) });
    assert.equal(mixedVerified.meanDeltaOnFullyMatchedSet, null);
    assert.equal(mixedVerified.allContextsMatchedAndMeasured, false);
    const foreignPlan = join(root, "other-plan.json");
    await writeFile(foreignPlan, JSON.stringify({ ...plan, judge: "different-judge" }));
    await assert.rejects(verifyRepetitions({ ...reopen, planPath: foreignPlan }), /plan or round count/u);
    for (const [parts, field] of [
      [["repeated.json"], "meanDeltaOnFullyMatchedSet"],
      [["round-02", "paired.json"], "measuredPairs"],
      [["round-02", "mutiny", "results.json"], "task_count"],
      [["round-02", "baseline", "export.json"], "task_count"],
    ]) {
      const path = join(intactOutput, ...parts), original = await readFile(path);
      const changed = Buffer.from(JSON.stringify({ ...JSON.parse(original), [field]: 0 }));
      await writeFile(path, changed);
      await assert.rejects(verifyRepetitions(reopen), /digest did not match/u);
      if (parts.length === 1) {
        await assert.rejects(verifyRepetitions({ ...reopen, reportDigest: digest(changed) }), /aggregate does not match/u);
      }
      await writeFile(path, original);
    }
    assert.deepEqual(await readFile(reportPath), reportBytes);
    assert.deepEqual(await verifyRepetitions(reopen), verified);
    const acrossRounds = await executeRepetitions({ ...roots, studyPath, planPath, envPath, output: join(root, "drift-across-rounds"),
      execute: fake(false), preflight, postflight: async (cwd, run, current) => ({ ...await postflight(cwd, run, current),
        stagedInputs: "sha256:" + (basename(dirname(run)) === "round-01" ? "b" : "c").repeat(64) }) });
    assert.equal(acrossRounds.startingInputsAcrossRounds, "different");
    assert.equal(acrossRounds.meanDeltaOnFullyMatchedSet, null);
    const unknownInputs = await executeRepetitions({ ...roots, studyPath, planPath, envPath, output: join(root, "unknown-inputs"),
      execute: fake(false), preflight: async () => {} });
    assert.equal(unknownInputs.startingInputsAcrossRounds, "not_reported");
    assert.equal(unknownInputs.meanDeltaOnFullyMatchedSet, null);
    const driftedInputs = join(root, "different-inputs");
    await assert.rejects(executePair({ ...roots, planPath, envPath, output: driftedInputs, execute: fake(false), preflight,
      postflight: async (cwd, run, current) => ({ ...await postflight(cwd, run, current),
        stagedInputs: "sha256:" + (basename(run) === "baseline" ? "b" : "c").repeat(64) }) }), /staged different starting materials/u);
    assert.deepEqual((await readdir(driftedInputs)).sort(), ["baseline", "mutiny"]);
    const second = join(root, "different");
    await assert.rejects(executePair({ ...roots, planPath, envPath, output: second, execute: fake(true), preflight, postflight }), /No comparison/u);
    assert.deepEqual(await readdir(second), ["baseline"]);
    assert.equal(starts.at(-1), baseline);
    await assert.rejects(executePair({ ...roots, planPath, envPath, output: join(root, "bad-receipt"), execute: fake(false, true), preflight, postflight }), /exact clean entry/u);
    assert.deepEqual(plan.dataset, { repo: "google/physical-engineerings-last-exam", revision: "1".repeat(40) });
    const smokeInputs = { ...roots, mode: "smoke", judge: plan.judge, servedRevision: "3".repeat(40) };
    await assert.rejects(inspectPair({ ...smokeInputs, servedRevision: "main" }), /full lowercase commit SHA/u);
    const { plan: smoke } = await inspectPair(smokeInputs);
    assert.deepEqual(smoke.dataset, { ...plan.dataset, publishedRevision: plan.dataset.revision, revision: "3".repeat(40) });
    assert.equal(smoke.attempts, 1);
    const smokePath = join(root, "smoke.json");
    const smokeRun = { ...roots, planPath: smokePath, envPath, execute: fake(false, false, false, false, smoke),
      preflight: async (_cwd, _env, current) => {
        assert.deepEqual(current, smoke);
        return { ...source, taskCount: 1 };
      },
      postflight: async () => ({ ...source, taskCount: 1, stagedInputs: stagedInput }) };
    await writeFile(smokePath, JSON.stringify(smoke));
    const smoked = await executePair({ ...smokeRun, output: join(root, "one-task") });
    assert.equal(smoked.matchedTotal, 1);
    assert.deepEqual(smoked.plan.dataset, smoke.dataset);
    await assert.rejects(executePair({ ...smokeRun, output: join(root, "wrong-revision"),
      execute: fake(true, false, false, false, smoke) }), /No comparison/u);
    await writeFile(smokePath, JSON.stringify({ ...smoke, dataset: { ...smoke.dataset, publishedRevision: "4".repeat(40) } }));
    await assert.rejects(executePair({ ...smokeRun, output: join(root, "rewritten-public-pin") }), /planned sources or settings changed/u);
    await writeFile(join(mutiny, "agent.mjs"), "// Different source\n");
    await assert.rejects(inspectPair({ ...roots, mode: "pilot", judge: "example-judge" }), /clean and committed/u);
  } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});
