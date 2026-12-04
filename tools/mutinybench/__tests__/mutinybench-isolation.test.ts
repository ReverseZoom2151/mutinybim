/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { disjointWorkerPaths, dockerEndpointAllowed, isolatedDockerArgs, parseIsolationArgs } from "../isolation";
import { snapshotWorkerInput, workerRuntimeProblems } from "../isolated-worker";

const IMAGE = `sha256:${"5".repeat(64)}`;
const base = ["--image", IMAGE, "--input", "source", "--out", "private"] as const;
const isolated = parseIsolationArgs([...base, "--reps", "2", "--agent", "reference"]);
const dirs = () => {
  const root = mkdtempSync(path.join(os.tmpdir(), "mutinybench-isolated-test-"));
  const input = path.join(root, "input"), scratch = path.join(root, "scratch"), outside = path.join(root, "outside");
  for (const dir of [input, scratch, outside]) mkdirSync(dir, { mode: 0o700 });
  return { input, scratch, outside };
};
const request = (reference_script: string | null) => JSON.stringify({
  id: "SYN-01", task: "edit", model: "empty", request: "Set a harmless synthetic label.", reference_script,
}) + "\n";

it("admits only a pinned local image and fixed built-ins, bounded repetitions, and no shell arguments", () => {
  expect(isolated).toMatchObject({ agent: "reference", reps: 2 });
  for (const more of [["--agent", "custom"], ["--reps", "4"], ["--agent-command", "node anything.js"], ["--image", "latest"], ["--network", "host"]]) {
    expect(() => parseIsolationArgs([...base, ...more])).toThrow();
  }
  expect(() => parseIsolationArgs(["--image", "tag", "--input", "source", "--out", "private"])).toThrow();
});

it("rejects all checkout roots and disjointness violations without treating a dot prefix as outside", () => {
  const repo = path.resolve("sample-root", "checkout"), worker = path.resolve("sample-root", "worktree"), privateRoot = path.resolve("sample-private");
  expect(() => disjointWorkerPaths(privateRoot, path.join(repo, "..cache"), [repo, worker])).toThrow(/outside/);
  expect(() => disjointWorkerPaths(path.join(worker, "hidden"), privateRoot, [repo, worker])).toThrow(/outside/);
  expect(() => disjointWorkerPaths(privateRoot, path.join(privateRoot, "nested"), [repo, worker])).toThrow(/contain/);
  expect(() => disjointWorkerPaths(privateRoot, path.resolve("another-private"), [repo, worker])).not.toThrow();
});

it("uses a strictly local daemon, no network, no root writes, exactly two mounts, no log driver or forwarded values", () => {
  expect(dockerEndpointAllowed("npipe:////./pipe/dockerDesktopLinuxEngine")).toBe(true);
  expect(dockerEndpointAllowed("unix:///var/run/docker.sock")).toBe(true);
  for (const url of ["https://build.invalid:443", "ssh://storage.invalid", "tcp://localhost:2375", "npipe:////another-machine/pipe/docker_engine"]) {
    expect(dockerEndpointAllowed(url)).toBe(false);
  }
  const args = isolatedDockerArgs(isolated, "safe-source", "private-out", 1000, 1000);
  expect(args).toEqual(expect.arrayContaining(["--network", "none", "--read-only", "--cap-drop", "ALL", "no-new-privileges", "--log-driver", "none"]));
  expect(args.filter((a) => a === "--mount")).toHaveLength(2);
  expect(args).toContain("type=bind,source=safe-source,target=/bench-input,readonly,bind-recursive=disabled");
  expect(args).toContain("type=bind,source=private-out,target=/bench-output,bind-recursive=disabled");
  expect(args).not.toContain("--env");
  expect(args).not.toContain("--publish");
  expect(args).not.toContain("--privileged");
  expect(args.at(-2)).toBe("reference");
});

it("fails closed if a positive runtime check loses read-only mounts, clean env, loopback-only or privilege restrictions", () => {
  const mountInfo = "9 1 a / / ro,relatime - overlay overlay rw\n10 9 a / /bench-input ro - tmpfs x rw\n" +
    "11 9 a / /bench-output rw - tmpfs x rw\n12 9 a / /tmp rw,nodev,nosuid,noexec - tmpfs x rw";
  const config = { uid: 1000, mountInfo, status: "CapEff:\t00000\nNoNewPrivs:\t1\n", interfaces: ["lo"], env: ["PATH", "HOME", "TMPDIR"] };
  expect(workerRuntimeProblems(config)).toEqual([]);
  expect(workerRuntimeProblems({ ...config, uid: 0, interfaces: ["lo", "eth0"], env: ["EXAMPLE_FAKE_SECRET"], mountInfo: mountInfo.replace("/bench-input ro", "/bench-input rw") }))
    .toEqual(["process_privileges", "network_namespace", "mount_modes", "environment"]);
  expect(workerRuntimeProblems({ ...config, mountInfo: mountInfo.replace(",noexec", "") })).toEqual(["scratch_flags"]);
});

it("copies exact bounded sealed bytes and references, never the undeclared contents of the private directory", () => {
  const { input, scratch } = dirs();
  const raw = request("reference.ts");
  writeFileSync(path.join(input, "requests.jsonl"), raw);
  writeFileSync(path.join(input, "reference.ts"), "// exact synthetic script");
  writeFileSync(path.join(input, "undeclared.txt"), "not copied by the worker");
  const proof = snapshotWorkerInput(input, scratch);
  expect(proof).toMatchObject({ count: 1, requestSha256: expect.stringMatching(/^[0-9a-f]{64}$/u) });
  expect(readFileSync(proof.requests, "utf8")).toBe(raw);
  expect(readFileSync(path.join(scratch, "reference.ts"), "utf8")).toBe("// exact synthetic script");
  expect(() => readFileSync(path.join(scratch, "undeclared.txt"))).toThrow();
});

it("refuses relative escapes, links to unrelated input trees, BOM rewrites and oversized source", () => {
  const { input, scratch, outside } = dirs();
  for (const rel of ["../outside/probe.ts", "C:/outside/probe.ts", "a\\outside.ts", "a/../outside.ts"]) {
    writeFileSync(path.join(input, "requests.jsonl"), request(rel));
    expect(() => snapshotWorkerInput(input, scratch)).toThrow(/portable relative/);
  }
  writeFileSync(path.join(input, "requests.jsonl"), "\ufeff" + request(null));
  expect(() => snapshotWorkerInput(input, scratch)).toThrow(/UTF-8/);
  writeFileSync(path.join(input, "requests.jsonl"), request("link/probe.ts"));
  writeFileSync(path.join(outside, "probe.ts"), "// harmless sibling");
  symlinkSync(outside, path.join(input, "link"), process.platform === "win32" ? "junction" : "dir");
  expect(() => snapshotWorkerInput(input, scratch)).toThrow(/cannot be links/);
  writeFileSync(path.join(input, "requests.jsonl"), Buffer.alloc(2 * 1024 * 1024 + 1));
  expect(() => snapshotWorkerInput(input, scratch)).toThrow(/Unbounded/);
});
