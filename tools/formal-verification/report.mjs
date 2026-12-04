/** Opt-in evidence reader. Hashes and coverage controls do not authenticate a tool run. */
import { createHash } from "node:crypto";
import { readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { claims, hasText, safeRelativePath, validId, validMethod } from "./claim-registry.mjs";
import { attachCoverageInputs, claimCoverage } from "./coverage.mjs";

export const items = Object.freeze([...claims]);
const coveragePaths = new Set(items.flatMap(({ assertions }) => assertions.flatMap(({ witnesses }) =>
  witnesses.flatMap((rule) => [rule.path, rule.trace, rule.negative]))).filter(Boolean));
const roles = new Set(["assertion", "reachability", "mutation"]);
const packetLocations = new WeakMap();
const hex = (value, size) => typeof value === "string" && value.length === size && !/[^0-9a-f]/u.test(value);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function ensure(ok, message) {
  if (!ok) throw new Error(message);
}

async function verifyArtifact(root, artifact) {
  ensure(safeRelativePath(artifact?.path) && hex(artifact?.sha256, 64), "Invalid artifact path or digest");
  const file = await realpath(resolve(root, ...artifact.path.split("/")));
  const rel = relative(root, file);
  ensure(rel && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel), "Artifact escapes the packet directory");
  const contents = await readFile(file);
  ensure(hash(contents) === artifact.sha256, "Artifact digest did not match: " + artifact.path);
  const needed = coveragePaths.has(artifact.path) || artifact.path.endsWith("/receipt.json") || artifact.path.endsWith(".cfg");
  return { path: artifact.path, sha256: artifact.sha256, ...(needed ? { contents } : {}) };
}

export async function readPacket(file) {
  const bytes = await readFile(file);
  const packet = JSON.parse(bytes.toString("utf8"));
  ensure(packet?.format === "mutinybim-verification/v1", "Unsupported evidence packet format");
  ensure(hex(packet.sourceRevision, 40) || hex(packet.sourceRevision, 64), "Packet must identify a full Git revision");
  ensure(Array.isArray(packet.checks) && packet.checks.length > 0, "Evidence packet has no checks");
  const root = await realpath(dirname(resolve(file)));
  const seen = new Set();
  const checks = [];
  const packetSha256 = hash(bytes);
  for (const check of packet.checks) {
    ensure(items.some(({ number }) => number === check?.item), "Unknown verification item");
    ensure(validId(check.id), "Invalid check ID");
    ensure(validMethod(check.method) && ["pass", "fail"].includes(check.outcome), "Invalid evidence method or outcome");
    const role = check.role ?? "assertion";
    ensure(roles.has(role), "Unknown check role");
    ensure(hasText(check.scope) && Array.isArray(check.assumptions) && check.assumptions.length > 0 && check.assumptions.every(hasText), "Evidence requires a scope and assumptions");
    ensure(hasText(check.tool?.name) && hasText(check.tool?.version), "Evidence must name its tool and version");
    ensure(Array.isArray(check.artifacts) && check.artifacts.length > 0, "Evidence requires an artifact");
    const key = check.item + ":" + check.id;
    ensure(!seen.has(key), "Duplicate check in packet: " + key);
    seen.add(key);
    const raw = await Promise.all(check.artifacts.map((artifact) => verifyArtifact(root, artifact)));
    const artifacts = raw.map(({ path, sha256 }) => ({ path, sha256 }));
    ensure(new Set(artifacts.map(({ path }) => path)).size === artifacts.length, "Duplicate artifact path in " + key);
    const entry = {
      item: check.item, id: check.id, method: check.method, outcome: check.outcome, role,
      scope: check.scope, assumptions: check.assumptions, tool: { name: check.tool.name, version: check.tool.version },
      artifacts, sourceRevision: packet.sourceRevision, packetSha256,
    };
    attachCoverageInputs(entry, raw.filter(({ contents }) => contents));
    packetLocations.set(entry, resolve(file));
    checks.push(entry);
  }
  return checks;
}

export function summarize(checks) {
  const byCheck = new Map();
  for (const check of checks) {
    const key = check.item + ":" + check.id;
    ensure(!byCheck.has(key), "Duplicate check across packets: " + key);
    byCheck.set(key, check);
  }
  return items.map((claim) => {
    const { number, id, name, method, owner, scope, boundary } = claim;
    const evidence = checks.filter((check) => check.item === number);
    const coverage = claimCoverage(claim, byCheck);
    const status = evidence.some((check) => check.outcome === "fail") ? "failed"
      : coverage.every((assertion) => assertion.status === "covered") ? method : "not-checked";
    return { number, claimId: id, name, owner, scope, boundary, status, coverage, evidence };
  });
}

const markdownText = (value) => String(value).replace(/[\r\n]/g, " ")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
  .replace(/[\\`*_\[\]~!|]/g, "\\$&");

function artifactLink(entry, artifact, output) {
  const packet = packetLocations.get(entry);
  const label = markdownText(artifact.path);
  if (!packet) return label;
  const path = relative(dirname(resolve(output)), resolve(dirname(packet), ...artifact.path.split("/")));
  // Relative links make the report portable with its evidence tree. Don't
  // expose an absolute local path for an artifact on another Windows volume.
  if (!path || isAbsolute(path)) return label + " (other volume)";
  return `[${label}](./${path.split(/[\\/]/).map(encodeURIComponent).join("/")})`;
}

export function reviewReceipt(checks, output, targetRevision) {
  ensure(!targetRevision || hex(targetRevision, 40) || hex(targetRevision, 64), "Expected a full target Git revision");
  const current = targetRevision ? checks.filter((entry) => entry.sourceRevision === targetRevision) : checks;
  const report = summarize(current);
  const lines = ["# Verification receipt", "",
    targetRevision ? `Target revision: \`${targetRevision}\`` : "No target revision supplied. Results retain their recorded source revisions.",
    "", "Each result is limited to the named scope and evidence. A hash identifies bytes. It is not approval or a proof.", ""];
  for (const item of report) {
    const historical = targetRevision ? checks.filter((entry) => entry.item === item.number && entry.sourceRevision !== targetRevision) : [];
    const onlyStale = !item.evidence.length && historical.length > 0;
    lines.push(`## ${item.number}. ${markdownText(item.name)} — ${onlyStale ? "stale for target" : item.status}`, "", markdownText(item.scope), "");
    for (const assertion of item.coverage.filter(({ status }) => status !== "covered")) {
      lines.push(`- ${markdownText(assertion.assertion)} — ${markdownText(assertion.status)}`);
    }
    for (const entry of [...item.evidence, ...historical]) {
      const stale = historical.includes(entry) ? "stale for target, recorded as " : "";
      lines.push(`- ${markdownText(entry.id)} — ${stale}${entry.outcome} · ${entry.method} · \`${entry.sourceRevision}\``);
      lines.push(`  - Scope: ${markdownText(entry.scope)}`);
      for (const artifact of entry.artifacts) lines.push(`  - ${artifactLink(entry, artifact, output)} (SHA-256 \`${artifact.sha256}\`)`);
    }
    lines.push("");
  }
  return { text: lines.join("\n") + "\n", report };
}

async function main(args) {
  const packetFiles = args.filter((arg) => !arg.startsWith("--"));
  const flags = args.filter((arg) => arg.startsWith("--"));
  const output = flags.filter((flag) => flag.startsWith("--markdown="));
  const targets = flags.filter((flag) => flag.startsWith("--at-revision="));
  ensure(output.length <= 1 && targets.length <= 1 && (!output.length || !flags.includes("--json")) && (!targets.length || output.length) &&
    flags.every((flag) => ["--json", "--require-all"].includes(flag) || output.includes(flag) || targets.includes(flag)),
  "Usage: node tools/formal-verification/report.mjs [--json | --markdown=<file> [--at-revision=<full-sha>]] [--require-all] [evidence.json ...]");
  const checks = (await Promise.all(packetFiles.map(readPacket))).flat();
  let report;
  if (output.length) {
    const file = output[0].slice("--markdown=".length);
    const target = targets[0]?.slice("--at-revision=".length);
    ensure(hasText(file) && (!targets.length || hasText(target)), "The receipt path and supplied revision must not be empty");
    const receipt = reviewReceipt(checks, file, target);
    await writeFile(file, receipt.text, { flag: "wx" });
    report = receipt.report;
  } else {
    report = summarize(checks);
  }
  if (flags.includes("--json")) {
    console.log(JSON.stringify({ format: "mutinybim-verification-report/v1", items: report }, null, 2));
  } else if (!output.length) {
    for (const item of report) {
      console.log(item.number + ". " + item.name + " — " + item.status);
      for (const check of item.coverage.filter(({ status }) => status !== "covered")) {
        const missing = check.missing.map(({ check, path }) => check + (path ? " (" + path + ")" : ""));
        console.log("   " + check.assertion + " — " + check.status + (missing.length ? " — " + missing.join(", ") : ""));
      }
      for (const e of item.evidence) {
        console.log("   " + e.id + " [" + e.role + "] " + e.outcome + " · " + e.tool.name + " " + e.tool.version);
        console.log("   Scope: " + e.scope);
      }
    }
  }
  if (report.some(({ status }) => status === "failed")) return 1;
  if (flags.includes("--require-all") && report.some(({ status }) => status === "not-checked")) return 2;
  return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 3;
  }
}
