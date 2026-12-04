// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import path from "node:path";
import { SOURCE_REVISION, WORKER_AGENTS, WORKER_IMAGE, type WorkerAgent } from "./isolation";
import { parseRequestSet, validFolderName } from "./plan";
import { readSummaries, runCommand } from "./runner";

const INPUT = "/bench-input", OUTPUT = "/bench-output";
const REQUESTS = "requests.jsonl";
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INPUT_BYTES = 16 * 1024 * 1024;
const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

export function workerRuntimeProblems(input: {
  readonly uid: number | undefined; readonly mountInfo: string; readonly status: string;
  readonly interfaces: readonly string[]; readonly env: readonly string[];
}): string[] {
  const options = new Map(input.mountInfo.split("\n").flatMap((line): [string, string[]][] => {
    const [, , , , name, mode] = line.split(" ", 7);
    return name && mode ? [[name, mode.split(",")]] : [];
  }));
  const errs: string[] = [];
  if (!input.uid || !/^CapEff:\s+0+$/mu.test(input.status) || !/^NoNewPrivs:\s+1$/mu.test(input.status)) errs.push("process_privileges");
  if (input.interfaces.length !== 1 || input.interfaces[0] !== "lo") errs.push("network_namespace");
  for (const [where, mode] of [["/", "ro"], [INPUT, "ro"], [OUTPUT, "rw"], ["/tmp", "rw"]] as const) {
    if (!options.get(where)?.includes(mode)) errs.push("mount_modes");
  }
  if (["nosuid", "nodev", "noexec"].some((flag) => !options.get("/tmp")?.includes(flag))) errs.push("scratch_flags");
  if (input.env.some((name) => !["PATH", "HOME", "TMPDIR", "GOMAXPROCS"].includes(name))) errs.push("environment");
  return [...new Set(errs)];
}

function checkRuntime(): void {
  if (workerRuntimeProblems({ uid: process.getuid?.(), mountInfo: readFileSync("/proc/self/mountinfo", "utf8"),
    status: readFileSync("/proc/self/status", "utf8"), interfaces: Object.keys(networkInterfaces()), env: Object.keys(process.env) }).length) {
    throw new Error("Unreviewed worker runtime.");
  }
}

function relativeScript(name: unknown): string {
  if (typeof name !== "string" || name.length > 200 || !name.endsWith(".ts") || name.split("/").some((part) => !validFolderName(part))) {
    throw new Error("A setup or reference script is not a portable relative TypeScript path.");
  }
  return name;
}

/** Copy only declared source bytes to trusted, fresh scratch. Never follow links out of the sealed mount. */
export function snapshotWorkerInput(root: string, scratch: string): { readonly count: number; readonly requestSha256: string; readonly snapshotSha256: string; readonly requests: string } {
  const readFrom = realpathSync(root);
  const bytes = new Map<string, Buffer>();
  let total = 0;
  const opened = new Set<string>();
  const file = (name: string) => {
    if (bytes.has(name)) return bytes.get(name)!;
    const source = path.join(readFrom, name);
    if (realpathSync(source) !== source) throw new Error("Sealed inputs cannot be links.");
    const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const row = fstatSync(fd);
      if (!row.isFile() || row.size > MAX_FILE_BYTES || opened.has(name.toLowerCase())) throw new Error("Unbounded or ambiguous sealed file.");
      // The fixed-size read is bounded even if the trusted host changes the file after stat.
      const content = Buffer.alloc(row.size + 1);
      let used = 0;
      while (used < content.length) {
        const got = readSync(fd, content, used, content.length - used, null);
        if (got === 0) break;
        used += got;
      }
      if (used !== row.size) throw new Error("Sealed file changed while being read.");
      const n = content.subarray(0, used);
      total += used;
      if (total > MAX_INPUT_BYTES) throw new Error("Sealed inputs exceed the worker byte limit.");
      bytes.set(name, n);
      opened.add(name.toLowerCase());
      return n;
    } finally { closeSync(fd); }
  };
  const decode = new TextDecoder("utf-8", { fatal: true });
  const primary = file(REQUESTS);
  // This guard preserves the raw SHA recorded alongside the runner's UTF-8 SHA.
  if (decode.decode(primary).charCodeAt(0) === 0xfeff || !Buffer.from(decode.decode(primary)).equals(primary)) throw new Error("Use canonical UTF-8 source bytes.");
  const rows = parseRequestSet(decode.decode(primary));
  if (rows.length === 0 || rows.length > 40) throw new Error("Use 1 through 40 private requests in one worker launch.");
  for (const row of rows) {
    for (const v of [row.setup_script, row.reference_script]) if (v !== undefined && v !== null) file(relativeScript(v));
  }
  for (const [name, raw] of bytes) {
    const dest = path.join(scratch, name);
    mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    writeFileSync(dest, raw, { flag: "wx", mode: 0o400 });
  }
  const exact = [...bytes.keys()].sort().map((name) => [name, digest(bytes.get(name)!)]);
  return { count: rows.length, requestSha256: digest(primary), snapshotSha256: digest(JSON.stringify(exact)), requests: path.join(scratch, REQUESTS) };
}

async function worker(args: readonly string[]): Promise<number> {
  const [image, name, reps] = args;
  if (args.length !== 3 || !image || !WORKER_IMAGE.test(image) || !name || !WORKER_AGENTS.includes(name as WorkerAgent) || !reps || !/^[1-3]$/u.test(reps)) return 2;
  process.umask(0o077);
  try { checkRuntime(); } catch { return 2; }
  const proofFile = path.join(OUTPUT, "worker.json");
  let stage = "source_pin";
  try {
    const source = readFileSync(".worker-source-revision", "utf8").trim();
    if (!SOURCE_REVISION.test(source)) throw new Error();
    stage = "sealed_snapshot";
    const snapshot = snapshotWorkerInput(INPUT, mkdtempSync("/tmp/mutinybench-input-"));
    stage = "trusted_runner";
    const code = await runCommand({
      agent: name, agentCommand: null, only: [], task: [], repeat: Number(reps), jobs: 1, timeLimitS: 120,
      runId: "run", out: OUTPUT, requests: snapshot.requests, requestsLabel: null, approve: "auto", promptTemplateFile: null,
    }, () => {}, { imageId: image, sourceRevision: source });
    const attempts = readSummaries(path.join(OUTPUT, "run"));
    const complete = code === 0 && attempts.length > 0 && attempts.every((attempt) => attempt.attribution === "agent" && attempt.agent_exit?.code === 0);
    writeFileSync(proofFile, JSON.stringify({
      schema: "mutinybench.isolated-worker/1", status: complete ? "completed" : "incomplete", image, source,
      network: "loopback-only", input: "read-only snapshot", root: "read-only", request_count: snapshot.count,
      requests_sha256: snapshot.requestSha256, sealed_snapshot_sha256: snapshot.snapshotSha256,
      agent: name, repetitions: Number(reps), attempts: attempts.length,
    }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    return complete ? 0 : 1;
  } catch {
    // Don't retain exception text, paths, request text, or raw child output in host or daemon logs.
    try { writeFileSync(proofFile, JSON.stringify({ schema: "mutinybench.isolated-worker/1", status: "failed", stage }) + "\n", { flag: "wx", mode: 0o600 }); } catch { /* bounded failure only */ }
    return 1;
  }
}

if (require.main === module) void worker(process.argv.slice(2)).then((code) => process.exit(code), () => process.exit(1));
