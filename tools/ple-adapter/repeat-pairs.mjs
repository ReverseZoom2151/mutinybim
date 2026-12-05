// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { executePair, inspectPair } from "./eval-pair.mjs";

const digest = (data) => "sha256:" + createHash("sha256").update(data).digest("hex");
const round = (n) => Math.round(n * 1_000_000) / 1_000_000;
const writeNew = (file, value) => writeFile(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
const below = (root, path) => {
  const tail = relative(root, path);
  return !tail || (!isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`));
};

/** Repetitions are separate official invocations. `--trials` is the organizer's concurrency, not repetitions. */
export function repetitionPlan(pairBytes, repetitions) {
  if (!Number.isInteger(repetitions) || repetitions < 2 || repetitions > 10) throw new Error("Choose 2–10 fresh repetitions explicitly.");
  const pair = JSON.parse(pairBytes);
  if (pair?.schema !== "mutiny-ple-plan/v1" || !["pilot", "full"].includes(pair.mode) || !Array.isArray(pair.taskIds) || !pair.taskIds.length) {
    throw new Error("Supply one exact, previously generated pair plan.");
  }
  return {
    schema: "mutiny-ple-repeated-study/v1", pairPlan: digest(pairBytes), repetitions, requestedArms: repetitions * 2,
    taskIds: [...pair.taskIds],
    orders: Array.from({ length: repetitions }, (_, index) => index % 2 ? ["mutiny", "baseline"] : ["baseline", "mutiny"]),
  };
}

function measuredSummary(taskIds, reports) {
  const byRound = reports.map((result) => new Map(result.rows.map((row) => [row.task, row])));
  const tasks = taskIds.map((id) => {
    const observations = byRound.map((rows) => rows.get(id));
    const deltas = observations.map((row) => row?.delta ?? null);
    const seen = deltas.filter((n) => n !== null);
    const contexts = observations.flatMap((row) => [row?.baseline.diagnostics.context, row?.mutiny.diagnostics.context]);
    const contextSet = new Set(contexts.filter(Boolean).map((obj) => JSON.stringify(Object.fromEntries(Object.entries(obj).sort()))));
    const sameContext = contextSet.size > 1 ? "different" : contexts.some((value) => !value) ? "not_reported" : "matched";
    return {
      task: id, deltas, measuredPairs: seen.length, startingContextAcrossRounds: sameContext,
      meanMeasuredDelta: seen.length ? round(seen.reduce((a, b) => a + b, 0) / seen.length) : null,
      minMeasuredDelta: seen.length ? Math.min(...seen) : null, maxMeasuredDelta: seen.length ? Math.max(...seen) : null,
      signs: { gains: seen.filter((n) => n > 0).length, ties: seen.filter((n) => n === 0).length,
        losses: seen.filter((n) => n < 0).length, unmeasured: deltas.length - seen.length },
    };
  });
  const inputReceipts = reports.map((result) => result.startingInputs);
  const inputDigests = new Set(inputReceipts.filter(Boolean).map(({ publishedTrees, stagedInputs }) => `${publishedTrees}:${stagedInputs}`));
  const startingInputsAcrossRounds = inputDigests.size > 1 ? "different" : inputReceipts.some((receipt) => !receipt) ? "not_reported" : "matched";
  const eligible = startingInputsAcrossRounds === "matched" &&
    tasks.every((row) => row.measuredPairs === reports.length && row.startingContextAcrossRounds === "matched");
  return {
    tasks, startingInputsAcrossRounds, allContextsMatchedAndMeasured: eligible,
    meanDeltaOnFullyMatchedSet: eligible ? round(tasks.reduce((total, row) => total + row.meanMeasuredDelta, 0) / tasks.length) : null,
  };
}

/** Fresh rounds, same protected config. Partial scores remain visible, never imputed as zeros. */
export async function executeRepetitions({ studyPath, planPath, organizer, baseline, mutiny, envPath, output, ratesPath, execute, preflight, postflight }) {
  const bytes = await readFile(planPath);
  const saved = JSON.parse(await readFile(studyPath, "utf8"));
  const study = repetitionPlan(bytes, saved.repetitions);
  if (JSON.stringify(saved) !== JSON.stringify(study)) throw new Error("The pair plan or repetition settings changed.");
  const single = JSON.parse(bytes);
  const { plan, roots } = await inspectPair({ organizer, baseline, mutiny, mode: single.mode, judge: single.judge,
    servedRevision: single.dataset?.revision });
  if (JSON.stringify(plan) !== JSON.stringify(single)) throw new Error("The exact input sources no longer match the repeated study.");
  const folder = join(await realpath(dirname(resolve(output))), basename(resolve(output)));
  const protectedPaths = await Promise.all([envPath, ...(ratesPath ? [ratesPath] : [])].map((path) => realpath(path)));
  if (Object.values(roots).some((root) => [folder, ...protectedPaths].some((path) => below(root, path)))) {
    throw new Error("Keep repeated results and protected configuration outside every entry and the organizer.");
  }
  const configDigest = async () => Promise.all(protectedPaths.map(async (path) => digest(await readFile(path))));
  const initialConfig = JSON.stringify(await configDigest());
  const checkPins = async () => {
    if (digest(await readFile(planPath)) !== study.pairPlan || JSON.stringify(await configDigest()) !== initialConfig) {
      throw new Error("The study inputs or protected settings changed between rounds. Completed rounds are kept.");
    }
  };
  await mkdir(folder, { mode: 0o700 });
  const reports = [], rounds = [];
  for (const [index, armOrder] of study.orders.entries()) {
    await checkPins();
    const id = `round-${String(index + 1).padStart(2, "0")}`;
    const root = join(folder, id);
    const result = await executePair({ planPath, organizer, baseline, mutiny, envPath: protectedPaths[0], output: root,
      ratesPath: protectedPaths[1], armOrder, execute, preflight, postflight });
    await checkPins();
    reports.push(result);
    rounds.push({ id, armOrder: result.armOrder, measuredPairs: result.measuredPairs, officialExit: result.organizerExit,
      pairedSummary: digest(await readFile(join(root, "paired.json"))) });
  }
  const summary = {
    schema: "mutiny-ple-repeated-report/v1", study, rounds,
    ...measuredSummary(study.taskIds, reports),
    organizerFinishedCleanly: rounds.every((item) => Object.values(item.officialExit).every((code) => code === 0)),
    randomSeed: "The pinned organizer and sponsor API configuration do not report a shared model seed.",
  };
  await writeNew(join(folder, "repeated.json"), summary);
  return summary;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [, , command, ...args] = process.argv;
  if (command === "plan" && args.length === 3 && /^\d{1,2}$/u.test(args[2])) {
    const [target, pair, count] = args;
    const plan = repetitionPlan(await readFile(pair), Number(count));
    await writeNew(target, plan);
    process.stdout.write(`Pinned ${plan.repetitions} fresh pairs (${plan.requestedArms} organizer invocations). Nothing ran.\n`);
  } else if (command === "run" && (args.length === 7 || args.length === 8)) {
    const [studyPath, planPath, organizer, baseline, mutiny, envPath, output, ratesPath] = args;
    const summary = await executeRepetitions({ studyPath, planPath, organizer, baseline, mutiny, envPath, output, ratesPath });
    process.stdout.write(`Verified ${summary.rounds.length} round receipts.\n`);
    if (!summary.allContextsMatchedAndMeasured || !summary.organizerFinishedCleanly) process.exitCode = 2;
  } else {
    throw new Error("Usage: repeat-pairs.mjs plan <new-study.json> <pair-plan.json> <2–10 repetitions>\n" +
      "       repeat-pairs.mjs run <study.json> <pair-plan.json> <organizer> <baseline> <mutiny> <private.env> <new-private-run-directory> [usd-rates.json]");
  }
}
