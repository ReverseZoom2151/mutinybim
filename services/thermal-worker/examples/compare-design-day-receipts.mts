// SPDX-License-Identifier: Apache-2.0
/** Offline read-only review of two saved bundles. No worker or network request. */
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { compareNativeDesignDayRuns, type DesignDayHead, type SavedNativeDesignDayRun } from "@permitzip/bim-pack-thermal";

async function json(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

async function bundle(path: string): Promise<SavedNativeDesignDayRun> {
  const raw = await json(path);
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("A bundle must name its four saved files.");
  const source = raw as Readonly<Record<string, unknown>>;
  const declaredOrigin = source.declaredOrigin;
  if (declaredOrigin !== "retained_native_artifact" && declaredOrigin !== "synthetic_fixture")
    throw new Error("A bundle must declare retained_native_artifact or synthetic_fixture.");
  const file = (key: string) => {
    const ref = source[key];
    if (typeof ref !== "string" || !ref.trim()) throw new Error(`The bundle is missing the ${key} file.`);
    return resolve(dirname(path), ref);
  };
  const [receipt, epJsonText, nativeCsv, nativeErr] = await Promise.all([
    json(file("receipt")), readFile(file("epJson"), "utf8"), readFile(file("nativeCsv"), "utf8"), readFile(file("nativeErr"), "utf8"),
  ]);
  return { declaredOrigin, receipt, epJsonText, nativeCsv, nativeErr };
}

try {
  const [baseline, candidate, suppliedHead, extra] = process.argv.slice(2);
  if (!baseline || !candidate || !suppliedHead || extra !== undefined)
    throw new Error("Usage: node --import tsx services/thermal-worker/examples/compare-design-day-receipts.mts baseline.json candidate.json head.json");
  const [a, b, rawHead] = await Promise.all([bundle(baseline), bundle(candidate), json(suppliedHead)]);
  if (typeof rawHead !== "object" || rawHead === null || Array.isArray(rawHead)) throw new Error("The reviewed head must be a model/revision/input pin.");
  const { modelId, modelRevision, epJsonDigest } = rawHead as DesignDayHead;
  const result = compareNativeDesignDayRuns(a, b, { modelId, modelRevision, epJsonDigest });
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
  if (result.verdict !== "compared") process.exitCode = 2;
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : "The saved evidence could not be read.") + "\n");
  process.exitCode = 1;
}
