// SPDX-License-Identifier: Apache-2.0
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { lstatSync, mkdtempSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

export const WORKER_AGENTS = ["noop", "echo", "reference", "reference-stdio"] as const;
export type WorkerAgent = typeof WORKER_AGENTS[number];
export const WORKER_ENTRY = ["/usr/bin/env", "-i", "PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/tmp", "TMPDIR=/tmp", "GOMAXPROCS=2", "node",
  "--import", "tsx", "tools/mutinybench/isolated-worker.ts"] as const;
export const WORKER_USAGE =
  "npm run mutinybench -- isolate --image sha256:<local image ID> --input <private dir with requests.jsonl> --out <separate private dir> [--agent noop|echo|reference|reference-stdio] [--reps 1–3]";
export const WORKER_IMAGE = /^sha256:[0-9a-f]{64}$/u;
export const SOURCE_REVISION = /^[0-9a-f]{40}$/u;

export type IsolationRequest = { readonly image: string; readonly input: string; readonly out: string; readonly agent: WorkerAgent; readonly reps: number };
export class IsolationRefusal extends Error {}

export function parseIsolationArgs(args: readonly string[]): IsolationRequest {
  const values = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i], value = args[i + 1];
    if (!key || !["--image", "--input", "--out", "--agent", "--reps"].includes(key) || !value || value.startsWith("--") || values.has(key)) {
      throw new IsolationRefusal("Use only the options listed for the isolated worker. Custom commands and options are not accepted.");
    }
    values.set(key, value);
  }
  const image = values.get("--image"), input = values.get("--input"), out = values.get("--out");
  if (!image || !WORKER_IMAGE.test(image) || !input || !out) throw new IsolationRefusal("Name an exact local worker image ID and separate private input and output directories.");
  const agent = values.get("--agent") ?? "noop";
  if (!WORKER_AGENTS.includes(agent as WorkerAgent)) throw new IsolationRefusal("Use a trusted built-in worker agent. External agent commands cannot run here.");
  const reps = values.get("--reps") ?? "1";
  if (!/^[1-3]$/u.test(reps)) throw new IsolationRefusal("Choose from one to three repetitions.");
  return { image, input, out, agent: agent as WorkerAgent, reps: Number(reps) };
}

const inside = (a: string, root: string): boolean => {
  const fold = (v: string) => process.platform === "win32" ? v.toLowerCase() : v;
  const rel = path.relative(fold(root), fold(a));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

export function disjointWorkerPaths(input: string, out: string, roots: readonly string[]): void {
  if (roots.some((root) => inside(input, root) || inside(out, root))) {
    throw new IsolationRefusal("Keep the isolated input and output outside every repository checkout.");
  }
  if (inside(input, out) || inside(out, input)) throw new IsolationRefusal("Use separate private input and output trees. Neither may contain the other.");
}

function directoryOf(value: string): string {
  try {
    const entry = lstatSync(value);
    if (!entry.isDirectory() || entry.isSymbolicLink()) throw new Error();
    const dir = realpathSync(value);
    // Docker --mount parses comma-separated CSV. These paths would change that interpretation.
    if (/[,\x00-\x1f"\x7f]/u.test(dir)) throw new Error();
    return dir;
  } catch {
    throw new IsolationRefusal("Use an existing local directory, not a link or a path with unsupported punctuation.");
  }
}

function checkoutRoots(repo: string): string[] {
  const result = spawnSync("git", ["-C", repo, "worktree", "list", "--porcelain", "-z"], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 20_000,
  });
  const asReal = (file: string) => { try { return realpathSync(file); } catch { return path.resolve(file); } };
  if (result.status !== 0 || !result.stdout) throw new IsolationRefusal("Run the launcher from a Git checkout so it can exclude its worktrees.");
  return [...new Set([asReal(repo), ...result.stdout.split("\0").flatMap((row) => row.startsWith("worktree ") ? [asReal(row.slice(9))] : [])])];
}

const windowsAcl = `
$ErrorActionPreference='Stop'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed=@($sid,'S-1-5-18','S-1-5-32-544')
$acl=[IO.Directory]::GetAccessControl($env:MUTINYBENCH_ACL_PATH)
if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { exit 1 }
foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
  if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { exit 1 }
}
exit 0`;

function isPrivate(dir: string): boolean {
  if (process.platform !== "win32") {
    const info = statSync(dir);
    return info.uid === process.getuid?.() && (info.mode & 0o077) === 0;
  }
  const encoded = Buffer.from(windowsAcl, "utf16le").toString("base64");
  return spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    env: { ...process.env, MUTINYBENCH_ACL_PATH: dir }, stdio: "ignore", windowsHide: true, timeout: 20_000,
  }).status === 0;
}

export function dockerEndpointAllowed(endpoint: string): boolean {
  return /^unix:\/\/\/[^\s]+$/u.test(endpoint) || /^npipe:\/\/{2,4}\.\/pipe\/[a-zA-Z0-9_-]+$/u.test(endpoint);
}

type DockerRun = (args: readonly string[], capture?: boolean, timeout?: number) => SpawnSyncReturns<string>;
const docker: DockerRun = (args, capture = false, timeout) => spawnSync("docker", [...args], {
  encoding: "utf8", stdio: ["ignore", capture ? "pipe" : "ignore", "ignore"], windowsHide: true, timeout,
});

/** No forwarded shell, port, device, volumes from another container, or inherited runtime environment. */
export function isolatedDockerArgs(request: IsolationRequest, input: string, output: string, uid: number, gid: number): string[] {
  return ["create", "--pull", "never", "--network", "none", "--read-only", "--cap-drop", "ALL",
    "--security-opt", "no-new-privileges", "--pids-limit", "128", "--memory", "2g", "--cpus", "2",
    "--init", "--log-driver", "none", "--user", `${uid}:${gid}`, "--workdir", "/opt/mutinybench",
    "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=256m,mode=1777",
    "--mount", `type=bind,source=${input},target=/bench-input,readonly,bind-recursive=disabled`,
    "--mount", `type=bind,source=${output},target=/bench-output,bind-recursive=disabled`,
    "--entrypoint", WORKER_ENTRY[0],
    request.image, ...WORKER_ENTRY.slice(1), request.image, request.agent, String(request.reps)];
}

/** An external local set enters a trusted Docker worker. Nothing it prints reaches the operator log. */
export function isolationCommand(args: readonly string[], repo: string, log: (msg: string) => void): number {
  try {
    const request = parseIsolationArgs(args);
    const input = directoryOf(request.input), out = directoryOf(request.out);
    disjointWorkerPaths(input, out, checkoutRoots(repo));
    for (const dir of [input, out]) {
      const inAnotherRepo = spawnSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], {
        encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true, timeout: 20_000,
      });
      if (inAnotherRepo.status === 0) throw new IsolationRefusal("Keep the isolated input and output outside every repository checkout.");
      if (!isPrivate(dir)) throw new IsolationRefusal("Use owner-only input and output directories (on Windows, only your user, SYSTEM, and local Administrators).");
    }
    const uid = process.getuid?.() ?? 1000, gid = process.getgid?.() ?? 1000;
    if (uid === 0) throw new IsolationRefusal("Run the launcher as a non-root user.");
    // Refuse an SSH/TCP or ambiguous override even if the local context default would work.
    if (process.env.DOCKER_HOST || process.env.DOCKER_CONTEXT) throw new IsolationRefusal("Select a local Docker context before launching. Environment overrides are not accepted.");
    const context = docker(["context", "inspect", "--format", "{{.Endpoints.docker.Host}}"], true, 20_000);
    const endpoint = context.stdout?.trim() ?? "";
    if (context.status !== 0 || !dockerEndpointAllowed(endpoint)) throw new IsolationRefusal("Select a local Docker Engine or Docker Desktop context.");
    const run: DockerRun = (params, capture, timeout) => docker(["--host", endpoint, ...params], capture, timeout);
    const inspected = run(["image", "inspect", "--format", '{{.Id}}|{{.Os}}|{{json (index .Config "Volumes")}}', request.image], true, 20_000);
    if (inspected.status !== 0 || inspected.stdout?.trim() !== `${request.image}|linux|null`) {
      throw new IsolationRefusal("Build the reviewed Linux worker image locally. The exact image must not declare extra volumes.");
    }
    const output = mkdtempSync(path.join(out, "mutinybench-isolated-"));
    const create = run(isolatedDockerArgs(request, input, output, uid, gid), true, 15_000);
    const container = create.stdout?.trim() ?? "";
    if (create.status !== 0 || !/^[0-9a-f]{64}$/u.test(container)) {
      throw new IsolationRefusal("The local engine could not create the isolated worker. No trace was written.");
    }
    try {
      // The exact owned instance is always removed, never other containers.
      const launched = run(["start", "--attach", container], false, 1_800_000);
      const ok = launched.status === 0;
      log(ok ? "Isolated worker completed. See the latest mutinybench-isolated-* directory in the private output root." :
        "Isolated worker did not complete. Inspect its private receipt and any retained run artifacts.");
      return ok ? 0 : 1;
    } finally {
      run(["rm", "-f", container], false, 15_000);
    }
  } catch (error) {
    log(error instanceof IsolationRefusal ? error.message : "The isolated worker could not start.");
    return 2;
  }
}
