import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { diagnoseReplay, minimizeTrace, pinRegression, readJson, writeJson } from "./trace-reduction.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const registryPath = "tools/formal-verification/protocol/trace-registry.json";
const format = "mutinybim-trace-replay/v1";
const categories = ["code", "spec", "fixture", "checker"];
const sha256 = value => createHash("sha256").update(value).digest("hex");
const require = createRequire(import.meta.url);

function trackedFile(repoRoot, path) {
  if (typeof path !== "string" || path.split("/").some(part => !part || part === "." || part === ".." ||
      /[\\:\u0000-\u0020]/u.test(part))) throw new Error("Not a repository-relative input: " + path);
  const file = resolve(repoRoot, path);
  try {
    const info = lstatSync(file);
    const from = relative(realpathSync(repoRoot), realpathSync(file));
    if (!info.isFile() || isAbsolute(from) || from === ".." || from.startsWith(".." + sep)) {
      throw new Error("Verification input is not a regular file inside the checkout: " + path);
    }
    return file;
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

function registry(repoRoot) {
  const file = trackedFile(repoRoot, registryPath);
  if (!file) return { document: null, registryHash: null };
  const raw = readFileSync(file);
  const document = JSON.parse(raw);
  if (document.format !== "mutinybim-trace-registry/v1" || !document.claim ||
      !Array.isArray(document.cases) || document.cases.length === 0) throw new Error("Invalid trace registry");
  for (const category of categories.filter(x => x !== "fixture")) {
    if (!Array.isArray(document.inputs?.[category]) || !document.inputs[category].length) {
      throw new Error("Registry has no " + category + " inputs");
    }
  }
  const names = new Set();
  for (const entry of document.cases) {
    if (!/^[a-z][a-z0-9-]*$/u.test(entry.id ?? "") || names.has(entry.id) ||
        typeof entry.path !== "string" ||
        !["steps", "finalRevision", "writes"].every(k => Number.isSafeInteger(entry.expected?.[k]) && entry.expected[k] >= 0) ||
        entry.expected.steps < 2 || entry.expected.finalRevision < 1 || entry.expected.writes < 1) {
      throw new Error("Invalid or duplicate trace case: " + entry.id);
    }
    names.add(entry.id);
  }
  return { document, registryHash: sha256(raw) };
}

function capture(repoRoot) {
  const { document, registryHash } = registry(repoRoot);
  const tsx = require("tsx/package.json").version;
  const inputs = [{ category: "checker", path: registryPath, sha256: registryHash }];
  for (const category of categories) {
    const paths = category === "fixture" ? (document?.cases ?? []).map(entry => entry.path) : document?.inputs[category] ?? [];
    for (const path of new Set(paths)) {
      if (path === registryPath) throw new Error("Registry input is pinned separately");
      const file = trackedFile(repoRoot, path);
      inputs.push({ category, path, sha256: file ? sha256(readFileSync(file)) : null });
    }
  }
  return { document, snapshot: { inputs, tools: { node: process.version, tsx } } };
}

export function compareSnapshots(previous, current) {
  const keyOf = entry => entry.category + "/" + entry.path;
  const before = new Map(previous.inputs.map(input => [keyOf(input), input]));
  const after = new Map(current.inputs.map(input => [keyOf(input), input]));
  const changes = [];
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key), next = after.get(key);
    if (!old || old.sha256 === null || !next || next.sha256 === null || old.sha256 !== next.sha256) {
      const { category, path } = next ?? old;
      changes.push({ category, path, reason: !next || next.sha256 === null ? "missing" : old ? "changed" : "added" });
    }
  }
  for (const name of new Set([...Object.keys(previous.tools), ...Object.keys(current.tools)])) {
    if (previous.tools[name] !== current.tools[name]) changes.push({ category: "checker", path: name, reason: "version-changed" });
  }
  return changes;
}

function git(args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
}

function run(out) {
  const { document, snapshot } = capture(root);
  if (!document || snapshot.inputs.some(item => item.sha256 === null)) throw new Error("Cannot replay with missing inputs");
  const revision = git(["rev-parse", "HEAD"]);
  const dirty = Boolean(git(["status", "--short", "--untracked-files=no"]));
  const start = new Date();
  const cases = document.cases.map(entry => {
    const replay = diagnoseReplay(trackedFile(root, entry.path));
    const matches = replay.kind === "passed" && Object.keys(entry.expected).every(k => replay.observed[k] === entry.expected[k]);
    return { id: entry.id, outcome: matches ? "passed" : "failed", expected: entry.expected, replay };
  });
  const changesDuringRun = compareSnapshots(snapshot, capture(root).snapshot);
  const outcome = changesDuringRun.length ? "invalidated-during-run" : cases.every(entry => entry.outcome === "passed") ? "passed" : "failed";
  const receipt = { format, claim: document.claim, sourceRevision: revision, dirty, startedAt: start.toISOString(),
    durationMs: Date.now() - start.getTime(), snapshot, cases, outcome, changesDuringRun };
  writeJson(out, receipt);
  return { outcome, cases: cases.map(({ id, outcome }) => ({ id, outcome })), output: out };
}

function status(evidence) {
  const receipt = readJson(evidence);
  if (receipt.format !== format || !Array.isArray(receipt.snapshot?.inputs) || !receipt.snapshot?.tools ||
      !["passed", "failed", "invalidated-during-run"].includes(receipt.outcome)) throw new Error("Not a trace replay receipt");
  let changes;
  try {
    const { snapshot } = capture(root);
    changes = compareSnapshots(receipt.snapshot, snapshot);
  } catch (error) {
    changes = [{ category: "checker", path: registryPath, reason: "inputs-not-readable", detail: error.message }];
  }
  return { freshness: changes.length || receipt.outcome === "invalidated-during-run" ? "stale" : "current",
    recordedOutcome: receipt.outcome, sourceRevision: receipt.sourceRevision, changes };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [action, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: {
    input: { type: "string" }, out: { type: "string" }, name: { type: "string" },
    keep: { type: "string", multiple: true }, evidence: { type: "string" },
  } });
  const { input, out, name, keep, evidence } = values;
  let result;
  if (action === "run" && out && Object.keys(values).length === 1) {
    result = run(resolve(out));
    if (result.outcome !== "passed") process.exitCode = 1;
  } else if (action === "status" && evidence && Object.keys(values).length === 1) {
    result = status(resolve(evidence));
    if (result.freshness !== "current" || result.recordedOutcome !== "passed") process.exitCode = 1;
  } else if (action === "minimize" && input && out && !name && !evidence) {
    if (keep?.some(value => !/^\d+$/u.test(value))) throw new Error("The --keep value must be a zero-based row index");
    const { schedule, ...details } = minimizeTrace(resolve(input), keep?.map(Number));
    writeJson(resolve(out), schedule);
    result = { ...details, output: out };
  } else if (action === "pin" && input && out && name && !keep && !evidence) {
    result = pinRegression(resolve(input), resolve(out), name);
  } else {
    throw new Error("Use run --out <new.json>, status --evidence <receipt.json>, " +
      "minimize --input <trace.json> --out <new.json> [--keep INDEX], or pin --input <trace.json> --out <new-dir> --name <label>");
  }
  console.log(JSON.stringify(result, null, 2));
}
