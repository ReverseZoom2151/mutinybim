import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const replayPath = fileURLToPath(new URL("./replay.mts", import.meta.url));
const root = fileURLToPath(new URL("../../../", import.meta.url));

export function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

export function writeJson(path, value) {
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
}

export function diagnoseReplay(file) {
  // Keep each replay in an isolated process. Removing an action can leave a
  // permanently waiting reply, and that is not a reproduction of a mismatch.
  const result = spawnSync(process.execPath, ["--import", "tsx", replayPath, file, "--diagnostic"], {
    cwd: root, encoding: "utf8", timeout: 40_000, maxBuffer: 1024 * 1024, windowsHide: true,
  });
  if (result.status === 0) {
    const observed = JSON.parse(result.stdout);
    if (!["steps", "finalRevision", "writes"].every(k => Number.isSafeInteger(observed[k]) && observed[k] >= 0)) {
      throw new Error("Replay did not return valid observations");
    }
    return { kind: "passed", observed };
  }
  if (result.status === 1 && !result.stdout) {
    try {
      const marker = "MUTINY_TRACE_DIAGNOSTIC ";
      const lines = result.stderr.split(/\r?\n/u).filter(line => line.startsWith(marker));
      const { assertion, index, message } = lines.length === 1 ? JSON.parse(lines[0].slice(marker.length)) : {};
      if (typeof assertion === "string" && Number.isSafeInteger(index) && index >= 0 && typeof message === "string") {
        return { kind: "mismatch", assertion, index, message };
      }
    } catch { /* For example, Zod rejected the input before replay. */ }
  }
  return { kind: "not-replayed", reason: [result.error?.message, result.stderr?.trim(), result.signal ?? result.status].filter(Boolean).join(" | ") };
}

export function minimizeTrace(inputFile, keep = []) {
  const input = readJson(inputFile);
  if (!Array.isArray(input) || input.length < 2 || input.length > 40 ||
      keep.some(index => !Number.isSafeInteger(index) || index < 0 || index >= input.length)) {
    throw new Error("Supply a replay schedule (2–40 rows) and valid zero-based keep indexes");
  }
  const original = diagnoseReplay(inputFile);
  if (original.kind !== "mismatch") {
    throw new Error("Reduction needs an observed behavior mismatch, not " + original.kind +
      (original.reason ? " (" + original.reason + ")" : ""));
  }
  const retained = new Set([0, original.index, input.length - 1, ...keep]);
  const tmp = mkdtempSync(join(tmpdir(), "mutiny-reduce-trace-"));
  const removed = [];
  let indices = input.map((_, index) => index);
  let attempts = 0;
  // Try large removals first, then verify every removable single row at the
  // final fixed point. Never repair expected values to create a reproduction.
  try {
    let partitions = 2;
    for (;;) {
      const choices = indices.filter(index => !retained.has(index));
      if (!choices.length) break;
      const chunk = Math.ceil(choices.length / partitions);
      let shortened = false;
      for (let offset = 0; offset < choices.length; offset += chunk) {
        const omit = choices.slice(offset, offset + chunk);
        const candidate = indices.filter(index => !omit.includes(index));
        const file = join(tmp, "trial-" + String(++attempts) + ".json");
        writeJson(file, candidate.map(index => input[index]));
        const result = diagnoseReplay(file);
        if (result.kind === "mismatch" && result.assertion === original.assertion &&
            candidate[result.index] === original.index) {
          indices = candidate;
          removed.push(...omit);
          partitions = Math.max(2, partitions - 1);
          shortened = true;
          break;
        }
      }
      if (shortened) continue;
      if (chunk === 1) break;
      partitions = Math.min(choices.length, partitions * 2);
    }
  } finally {
    // This directory is created by mkdtemp for these generated trials only.
    rmSync(tmp, { recursive: true, force: true });
  }
  return {
    schedule: indices.map(index => input[index]),
    originalRows: input.length, finalRows: indices.length, attempts,
    requiredIndexes: [...retained].sort((a, b) => a - b),
    removedIndexes: removed.sort((a, b) => a - b),
    mismatch: { assertion: original.assertion, originalIndex: original.index, index: indices.indexOf(original.index) },
  };
}

export function pinRegression(inputFile, outDir, name) {
  if (!/^[a-z][a-z0-9-]*$/u.test(name)) throw new Error("Choose a lowercase test name using letters, numbers and dashes");
  const schedule = readJson(inputFile);
  if (!Array.isArray(schedule) || schedule.length < 2 || schedule.length > 40) throw new Error("Input is not a replay schedule");
  const replay = diagnoseReplay(inputFile);
  if (replay.kind === "not-replayed") throw new Error("Cannot pin an invalid or unfinished replay: " + replay.reason);
  const dir = resolve(outDir);
  const importFrom = relative(dir, replayPath).split(sep).join("/");
  if (/^(?:[a-z]:|\/)/iu.test(importFrom)) throw new Error("Put the test on the same filesystem as the replay checker");
  mkdirSync(dir); // A fresh directory avoids replacing an existing test/fixture.
  const fixture = join(dir, name + ".json");
  const test = join(dirname(fixture), name + ".test.mts");
  const specifier = importFrom.startsWith(".") ? importFrom : "./" + importFrom;
  const digest = createHash("sha256").update(JSON.stringify(schedule)).digest("hex");
  writeJson(fixture, schedule);
  writeFileSync(test, [
    'import assert from "node:assert/strict";',
    'import { createHash } from "node:crypto";',
    'import { readFile } from "node:fs/promises";',
    'import { test } from "node:test";',
    'import { replayWitness } from ' + JSON.stringify(specifier) + ';',
    '',
    'test(' + JSON.stringify(name.replaceAll("-", " ")) + ', async () => {',
    '  const schedule = JSON.parse(await readFile(new URL(' + JSON.stringify("./" + basename(fixture)) + ', import.meta.url), "utf8"));',
    '  assert.equal(createHash("sha256").update(JSON.stringify(schedule)).digest("hex"),',
    '    ' + JSON.stringify(digest) + ', "replay fixture changed");',
    '  const result = await replayWitness(schedule);',
    '  assert.equal(result.steps, schedule.length);',
    '  assert.equal(result.finalRevision, schedule.at(-1)[6]);',
    '});',
    '',
  ].join("\n"), { flag: "wx" });
  return { fixture, test };
}
