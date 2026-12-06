// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { compareRuns } from "./compare-runs.mjs";
import { executePair, inspectPair } from "./eval-pair.mjs";

const digest = (data) => "sha256:" + createHash("sha256").update(data).digest("hex");
const SHA256 = /^sha256:[a-f0-9]{64}$/u;
const MAX_METADATA = 4 * 1024 * 1024;
const ARMS = ["baseline", "mutiny"];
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

function completedStudy(study, rounds, reports) {
  return {
    schema: "mutiny-ple-repeated-report/v1", study, rounds,
    ...measuredSummary(study.taskIds, reports),
    organizerFinishedCleanly: rounds.every((item) => Object.values(item.officialExit).every((code) => code === 0)),
    randomSeed: "The pinned organizer and sponsor API configuration do not report a shared model seed.",
  };
}

function parseMetadata(bytes) {
  try { return JSON.parse(bytes); }
  catch { throw new Error("A required study metadata file does not contain valid JSON."); }
}

async function localMetadata(root, parts, pin) {
  let path = root;
  for (const [i, part] of parts.entries()) {
    path = join(path, part);
    const info = await lstat(path).catch(() => null);
    const last = i === parts.length - 1;
    if (!info || info.isSymbolicLink() || (last ? !info.isFile() || info.size > MAX_METADATA : !info.isDirectory())) {
      throw new Error("A required study metadata file is missing, too large, or not at its fixed local location.");
    }
  }
  const bytes = await readFile(path);
  if (bytes.length > MAX_METADATA) throw new Error("A required study metadata file is too large.");
  const sha = digest(bytes);
  if (pin !== undefined && (!SHA256.test(pin ?? "") || pin !== sha)) throw new Error("A study metadata digest did not match its saved pin.");
  return { data: parseMetadata(bytes), sha };
}

/** Reopen a saved report pinned independently by the operator. No organizer, assets, logs, or providers run. */
export async function verifyRepetitions({ planPath, output, reportDigest }) {
  if (!SHA256.test(reportDigest ?? "")) throw new Error("Supply the saved SHA-256 pin for repeated.json.");
  const pairPath = resolve(planPath);
  const pairFile = await lstat(pairPath);
  if (!pairFile.isFile() || pairFile.size > MAX_METADATA) throw new Error("The pair plan is not a regular, bounded file.");
  const planBytes = await readFile(pairPath);
  if (planBytes.length > MAX_METADATA) throw new Error("The pair plan is too large.");
  const plan = parseMetadata(planBytes);
  const folder = await realpath(output);
  const { data: prior } = await localMetadata(folder, ["repeated.json"], reportDigest);
  const study = repetitionPlan(planBytes, prior.study?.repetitions);
  if (!isDeepStrictEqual(prior.study, study) || !Array.isArray(prior.rounds) || prior.rounds.length !== study.orders.length) {
    throw new Error("The pair plan or round count differs from the saved study.");
  }
  const reports = [], rounds = [];
  for (const [index, order] of study.orders.entries()) {
    const id = `round-${String(index + 1).padStart(2, "0")}`;
    const pin = prior.rounds[index];
    if (pin?.id !== id || !SHA256.test(pin.pairedSummary ?? "")) throw new Error("The saved round receipt does not identify this exact round.");
    const { data: pair, sha } = await localMetadata(folder, [id, "paired.json"], pin.pairedSummary);
    if (!isDeepStrictEqual(pair.plan, plan) || !isDeepStrictEqual(pair.armOrder, order) ||
        !ARMS.every((arm) => [0, 1].includes(pair.organizerExit?.[arm]) &&
          SHA256.test(pair.sourceDigests?.[arm] ?? "") && SHA256.test(pair.exportDigests?.[arm] ?? ""))) {
      throw new Error("A round does not match the saved plan, arm order, or organizer receipt pins.");
    }
    const results = [];
    for (const arm of ARMS) {
      const { data: result } = await localMetadata(folder, [id, arm, "results.json"], pair.sourceDigests[arm]);
      const { data: entry } = await localMetadata(folder, [id, arm, "export.json"], pair.exportDigests[arm]);
      if (result.model !== plan.model || result.judge_model !== plan.judge || result.tasks_repo !== plan.dataset.repo ||
          result.tasks_revision !== plan.dataset.revision || result.submission !== `mutiny-ple-${arm}` ||
          entry.harness?.name !== result.submission || entry.harness.model_api !== plan.model ||
          entry.harness.commit !== plan.entries[arm] || entry.harness.dirty !== false ||
          !/^[a-f0-9]{64}$/u.test(entry.dev_set ?? "") || entry.dev_set !== pair.organizerDevSet) {
        throw new Error("An organizer receipt does not match the exact planned entry and dataset.");
      }
      results.push(result);
    }
    const replay = compareRuns(results[0], results[1]);
    const scoresOf = ({ rows }) => rows.map(({ task, baseline, mutiny, delta }) => ({
      task, baseline: [baseline.score, baseline.measured], mutiny: [mutiny.score, mutiny.measured], delta,
    }));
    if (!isDeepStrictEqual(replay.rows.map(({ task }) => task), [...study.taskIds].sort()) ||
        !isDeepStrictEqual(scoresOf(replay), scoresOf(pair)) || replay.measuredPairs !== pair.measuredPairs ||
        replay.complete !== pair.complete) {
      throw new Error("Recorded scores or measurement flags do not match the reopened organizer totals.");
    }
    reports.push(pair);
    rounds.push({ id, armOrder: order, measuredPairs: replay.measuredPairs, officialExit: pair.organizerExit, pairedSummary: sha });
  }
  const summary = completedStudy(study, rounds, reports);
  if (!isDeepStrictEqual(summary, prior)) throw new Error("The saved study aggregate does not match its round receipts.");
  return { reportDigest, verifiedRounds: rounds.length, verifiedOrganizerReceipts: rounds.length * 4,
    allContextsMatchedAndMeasured: summary.allContextsMatchedAndMeasured,
    meanDeltaOnFullyMatchedSet: summary.meanDeltaOnFullyMatchedSet,
    organizerFinishedCleanly: summary.organizerFinishedCleanly };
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
  const summary = completedStudy(study, rounds, reports);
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
  } else if (command === "verify" && args.length === 3) {
    const [planPath, output, reportDigest] = args;
    const receipt = await verifyRepetitions({ planPath, output, reportDigest });
    process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
  } else {
    throw new Error("Usage: repeat-pairs.mjs plan <new-study.json> <pair-plan.json> <2–10 repetitions>\n" +
      "       repeat-pairs.mjs run <study.json> <pair-plan.json> <organizer> <baseline> <mutiny> <private.env> <new-private-run-directory> [usd-rates.json]\n" +
      "       repeat-pairs.mjs verify <pair-plan.json> <existing-private-run-directory> <sha256:repeated-json-digest>");
  }
}
