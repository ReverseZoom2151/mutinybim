// SPDX-License-Identifier: Apache-2.0
import { lstat, open, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { parseDiagnostics } from "./diagnostics.mjs";

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const armName = /^mutiny-ple-(?:baseline|mutiny)$/u;

function inside(root, file) {
  const tail = relative(root, file);
  return Boolean(tail) && !isAbsolute(tail) && tail !== ".." && !tail.startsWith(`..${sep}`);
}

async function oneDiagnostic(root, arm, trial) {
  if (typeof trial !== "string" || !trial) return { state: "not_reported" };
  if (isAbsolute(trial) || trial.split(/[\\/]/u).includes("..")) return { state: "invalid" };
  const candidate = resolve(root, trial, "agent", `${arm}.txt`);
  if (!inside(root, candidate)) return { state: "invalid" };
  try {
    const resolved = await realpath(candidate);
    if (!inside(root, resolved) || !(await lstat(candidate)).isFile()) return { state: "invalid" };
    const fd = await open(resolved, "r");
    try {
      const stat = await fd.stat();
      if (!stat.isFile() || stat.size > MAX_LOG_BYTES) return { state: "unavailable" };
      // Do not load arbitrary trajectories or verifier files, or include console contents in a report.
      const bytes = Buffer.alloc(stat.size + 1);
      let total = 0;
      while (total < bytes.length) {
        const { bytesRead } = await fd.read(bytes, total, bytes.length - total, total);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (total !== stat.size) return { state: "unavailable" };
      return parseDiagnostics(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, total)));
    } finally { await fd.close(); }
  } catch (error) {
    if (error?.code === "ENOENT") return { state: "not_reported" };
    return { state: "unavailable" };
  }
}

/** Reopen only this adapter's bounded diagnostic frame in the fixed run-local Harbor agent console. */
export async function collectRunDiagnostics(summaryPath, result) {
  if (!armName.test(result?.submission ?? "") || !Array.isArray(result?.tasks) || result.tasks.length > 200) return new Map();
  const root = await realpath(dirname(resolve(summaryPath)));
  const rows = new Map();
  const knownTrials = new Map();
  for (const row of result.tasks) {
    if (typeof row?.trial !== "string" || !row.trial) continue;
    const key = resolve(root, row.trial);
    knownTrials.set(key, (knownTrials.get(key) ?? 0) + 1);
  }
  for (const row of result.tasks) {
    if (typeof row?.id !== "string") continue;
    rows.set(row.id, typeof row.trial === "string" && knownTrials.get(resolve(root, row.trial)) > 1
      ? { state: "invalid" }
      : await oneDiagnostic(root, result.submission, row.trial));
  }
  return rows;
}
