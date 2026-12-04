/** Opt-in evidence reader. It checks declared artifact hashes, not the truth of an arbitrary packet. */
import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const items = Object.freeze([
  [1, "Save and retry protocol", "model-checked"],
  [2, "TypeScript replay", "implementation-tested"],
  [3, "Approval to apply", "model-checked"],
  [4, "Opening host relationships", "model-checked"],
  [5, "Independent 2D room coverage", "implementation-tested"],
  [6, "Geometry theorem", "proved"],
  [7, "IFC delivery requirements", "fixture-validated"],
  [8, "IFC import fidelity", "implementation-tested"],
  [9, "Cross-organization sharing", "model-checked"],
  [10, "SHACL graph validation", "fixture-validated"],
  [11, "Evidence report", "implementation-tested"],
].map(([number, name, method]) => Object.freeze({ number, name, method })));

const methods = new Set(items.map(({ method }) => method));
const roles = new Set(["assertion", "reachability", "mutation"]);
const hasText = (value) => typeof value === "string" && value.trim().length > 0 && !/[\u0000-\u001f]/u.test(value);
const hex = (value, size) => typeof value === "string" && value.length === size && !/[^0-9a-f]/u.test(value);
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

function ensure(ok, message) {
  if (!ok) throw new Error(message);
}

function safeArtifactPath(path) {
  return typeof path === "string" && path.split("/").every((component) =>
    component && component !== "." && component !== ".." && !/[\\:\u0000-\u001f]/u.test(component));
}

async function verifyArtifact(root, artifact) {
  ensure(safeArtifactPath(artifact?.path) && hex(artifact?.sha256, 64), "Invalid artifact path or digest");
  const file = await realpath(resolve(root, ...artifact.path.split("/")));
  const rel = relative(root, file);
  ensure(rel && rel !== ".." && !rel.startsWith("../") && !rel.startsWith("..\\") && !isAbsolute(rel), "Artifact escapes the packet directory");
  ensure(hash(await readFile(file)) === artifact.sha256, "Artifact digest did not match: " + artifact.path);
  return { path: artifact.path, sha256: artifact.sha256 };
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
  for (const check of packet.checks) {
    ensure(items.some(({ number }) => number === check?.item), "Unknown verification item");
    ensure(typeof check.id === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(check.id), "Invalid check ID");
    ensure(methods.has(check.method) && ["pass", "fail"].includes(check.outcome), "Invalid evidence method or outcome");
    const role = check.role ?? "assertion";
    ensure(roles.has(role), "Unknown check role");
    ensure(hasText(check.scope) && Array.isArray(check.assumptions) && check.assumptions.length > 0 && check.assumptions.every(hasText), "Evidence requires a scope and assumptions");
    ensure(hasText(check.tool?.name) && hasText(check.tool?.version), "Evidence must name its tool and version");
    ensure(Array.isArray(check.artifacts) && check.artifacts.length > 0, "Evidence requires an artifact");
    const key = check.item + ":" + check.id;
    ensure(!seen.has(key), "Duplicate check in packet: " + key);
    seen.add(key);
    const artifacts = await Promise.all(check.artifacts.map((artifact) => verifyArtifact(root, artifact)));
    checks.push({
      item: check.item, id: check.id, method: check.method, outcome: check.outcome, role,
      scope: check.scope, assumptions: check.assumptions, tool: { name: check.tool.name, version: check.tool.version },
      artifacts, sourceRevision: packet.sourceRevision, packetSha256: hash(bytes),
    });
  }
  return checks;
}

export function summarize(checks) {
  const seen = new Set();
  for (const check of checks) {
    const key = check.item + ":" + check.id;
    ensure(!seen.has(key), "Duplicate check across packets: " + key);
    seen.add(key);
  }
  return items.map(({ number, name, method }) => {
    const evidence = checks.filter((check) => check.item === number);
    const status = evidence.some((check) => check.outcome === "fail") ? "failed"
      : evidence.some((check) => check.method === method && check.role === "assertion" && check.outcome === "pass") ? method
      : "not-checked";
    return { number, name, status, evidence };
  });
}

async function main(args) {
  const packetFiles = args.filter((arg) => !arg.startsWith("--"));
  const flags = args.filter((arg) => arg.startsWith("--"));
  ensure(flags.every((flag) => ["--json", "--require-all"].includes(flag)),
    "Usage: node tools/formal-verification/report.mjs [--json] [--require-all] [evidence.json ...]");
  const checks = (await Promise.all(packetFiles.map(readPacket))).flat();
  const report = summarize(checks);
  if (flags.includes("--json")) {
    console.log(JSON.stringify({ format: "mutinybim-verification-report/v1", items: report }, null, 2));
  } else {
    for (const item of report) {
      console.log(item.number + ". " + item.name + " — " + item.status);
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
