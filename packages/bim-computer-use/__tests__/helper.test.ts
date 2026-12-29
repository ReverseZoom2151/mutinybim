/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The one helper start path (#3510). The live cases start Node itself as the helper, pinned by the digest of the
// running Node binary, so they need no download and no installed app.

import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { buildHelperEnv, checkHandshake, checkHelperDigest, prepareHelper, spawnHelper, type HelperSpec } from "../src/helper";
import { RefusedError } from "../src/refusal";
import { sha384 } from "../src/trace";

const SECRET = "sk-test-0123456789abcdef-must-never-reach-a-helper";
const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);

const POSIX_PARENT = { PATH: "/usr/bin:/bin", LANG: "en_GB.UTF-8", HOME: "/home/me", OPENAI_API_KEY: SECRET, ANTHROPIC_API_KEY: SECRET, GITHUB_TOKEN: SECRET, MUTINY_SIGNING_KEY: SECRET };
const WIN_PARENT = { Path: "C:\\Windows\\system32", SystemRoot: "C:\\Windows", TEMP: "C:\\tmp", USERPROFILE: "C:\\Users\\me", AWS_SECRET_ACCESS_KEY: SECRET, path: "C:\\other" };

describe("the helper's environment: an allow-list, telemetry off, and nothing else", () => {
  it("passes system paths and the locale, and never a key or token from our environment", () => {
    const built = buildHelperEnv(POSIX_PARENT, "linux");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.env).toEqual({ PATH: "/usr/bin:/bin", LANG: "en_GB.UTF-8", DO_NOT_TRACK: "1" });
    expect(JSON.stringify(built.env)).not.toContain(SECRET);
    expect(built.passed).toEqual(["DO_NOT_TRACK", "LANG", "PATH"]);
  });

  it("matches Windows names without regard to case, keeps one of each, and drops the profile folder", () => {
    const built = buildHelperEnv(WIN_PARENT, "win32");
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.env).toEqual({ PATH: "C:\\Windows\\system32", SystemRoot: "C:\\Windows", TEMP: "C:\\tmp", DO_NOT_TRACK: "1" });
    expect(JSON.stringify(built.env)).not.toContain(SECRET);
  });

  it("adds a helper's own telemetry-off variables", () => {
    const built = buildHelperEnv(POSIX_PARENT, "linux", { SOME_DRIVER_TELEMETRY: "0" });
    expect(built.ok && built.env.SOME_DRIVER_TELEMETRY).toBe("0");
  });

  it.each([
    ["a secret-looking name", { OPENAI_API_KEY: "x" }],
    ["a name that replaces an allow-listed one", { PATH: "/evil" }],
    ["a lower-case name", { telemetry: "0" }],
    ["a long value", { DRIVER_TELEMETRY: "x".repeat(65) }],
  ])("refuses %s among the telemetry variables", (_why, extra) => {
    expect(code(buildHelperEnv(POSIX_PARENT, "linux", extra))).toBe("helper_env_refused");
  });

  it("fails closed when the environment cannot be built: a missing SystemRoot on Windows", () => {
    expect(code(buildHelperEnv({ Path: "C:\\Windows" }, "win32"))).toBe("helper_env_refused");
  });

  it("fails closed when reading our own environment throws, instead of falling back to it", () => {
    const broken = new Proxy({}, { ownKeys: () => { throw new Error("broken"); } }) as NodeJS.ProcessEnv;
    expect(code(buildHelperEnv(broken, "linux"))).toBe("helper_env_refused");
  });
});

describe("pinned helper digests (sha384)", () => {
  const bytes = Buffer.from("a helper binary");
  const read = () => bytes;
  it("accepts the pinned digest", () => {
    expect(checkHelperDigest("/opt/helper", sha384(bytes), read)).toEqual({ ok: true, sha384: sha384(bytes) });
  });
  it("refuses a swapped binary and says how to fix it", () => {
    const result = checkHelperDigest("/opt/helper", sha384("another binary"), read);
    expect(code(result)).toBe("digest_mismatch");
    expect(!result.ok && result.detail).toMatch(/reinstall the pinned version|update the committed digest/);
  });
  it("refuses a digest that is not sha384", () => {
    expect(code(checkHelperDigest("/opt/helper", "ab".repeat(32), read))).toBe("digest_mismatch");
  });
  it("refuses a file it cannot read", () => {
    expect(code(checkHelperDigest("/opt/helper", sha384(bytes), () => { throw new Error("missing"); }))).toBe("digest_mismatch");
  });
});

describe("the handshake: protocol version and rule list must match exactly", () => {
  const expected = { protocol: 1, rules: ["no-network", "read-only"] };
  it("accepts a match in any order", () => {
    expect(code(checkHandshake(JSON.stringify({ protocol: 1, rules: ["read-only", "no-network"] }), expected))).toBe("ok");
  });
  it.each([
    ["another protocol", JSON.stringify({ protocol: 2, rules: ["no-network", "read-only"] })],
    ["a missing rule", JSON.stringify({ protocol: 1, rules: ["read-only"] })],
    ["an extra rule", JSON.stringify({ protocol: 1, rules: ["no-network", "read-only", "types-keys"] })],
    ["no rule list", JSON.stringify({ protocol: 1 })],
    ["a line that is not JSON", "hello"],
  ])("refuses %s", (_why, line) => {
    expect(code(checkHandshake(line, expected))).toBe("helper_protocol_mismatch");
  });
});

describe("prepareHelper refuses before anything starts", () => {
  const spec = (over: Partial<HelperSpec>): HelperSpec => ({ name: "t", version: "1", executable: "/opt/helper", binary: { kind: "pinned", sha384: sha384("good") }, args: [], cwd: "/tmp", ...over });
  const deps = { env: POSIX_PARENT, platform: "linux" as const, readFile: () => Buffer.from("good") };
  it.each([
    ["a relative program path", spec({ executable: "helper" }), "helper_launch_refused"],
    ["a NUL in an argument", spec({ args: ["a\0b"] }), "helper_launch_refused"],
    ["a swapped binary", spec({ binary: { kind: "pinned", sha384: sha384("bad") } }), "digest_mismatch"],
  ])("refuses %s", (_why, s, expected) => {
    expect(code(prepareHelper(s, deps))).toBe(expected);
  });
  it("refuses a Windows batch file, which would run through a shell", () => {
    expect(code(prepareHelper(spec({ executable: "C:\\h\\helper.cmd", binary: { kind: "system-browser" } }), { ...deps, platform: "win32", env: WIN_PARENT }))).toBe("helper_launch_refused");
  });
  it("records the helper's name, version, digest and the names, not values, of what it passed", () => {
    const prepared = prepareHelper(spec({}), deps);
    expect(prepared.ok && prepared.trace).toEqual({ name: "t", version: "1", binary: "pinned", sha384: sha384("good"), passed: ["DO_NOT_TRACK", "LANG", "PATH"] });
    expect(JSON.stringify(prepared.ok && prepared.trace)).not.toContain("/usr/bin");
  });
});

describe("spawnHelper starts a real child (Node, pinned by its own digest)", () => {
  const node = process.execPath;
  const nodeDigest = sha384(readFileSync(node));
  const parent = { ...process.env, MUTINY_TEST_API_KEY: SECRET, OPENAI_API_KEY: SECRET };
  const helper = (hello: object): HelperSpec => ({
    name: "echo-helper",
    version: process.version,
    executable: node,
    binary: { kind: "pinned", sha384: nodeDigest },
    args: ["-e", `process.stdout.write(${JSON.stringify(JSON.stringify(hello))} + "\\n" + JSON.stringify(process.env) + "\\n")`],
    cwd: tmpdir(),
    handshake: { protocol: 1, rules: ["read-only"], timeoutMs: 10_000 },
  });

  it("never lets a secret in our environment reach the child", async () => {
    const started = await spawnHelper(helper({ protocol: 1, rules: ["read-only"] }), { env: parent });
    const [envLine] = await new Promise<string[]>((resolve) => {
      const rest: string[] = [];
      started.lines?.on("line", (line) => rest.push(line));
      started.lines?.on("close", () => resolve(rest));
    });
    expect(envLine).toBeDefined();
    expect(envLine).not.toContain(SECRET);
    const childEnv = JSON.parse(envLine ?? "{}") as Record<string, string>;
    expect(childEnv.DO_NOT_TRACK).toBe("1");
    expect(childEnv).not.toHaveProperty("MUTINY_TEST_API_KEY");
    expect(childEnv).not.toHaveProperty("OPENAI_API_KEY");
    expect(started.trace.sha384).toBe(nodeDigest);
    expect(started.trace.passed).not.toContain("OPENAI_API_KEY");
  }, 30_000);

  it("refuses and stops a helper that speaks another protocol", async () => {
    const run = spawnHelper(helper({ protocol: 2, rules: ["read-only"] }), { env: parent });
    await expect(run).rejects.toBeInstanceOf(RefusedError);
    await expect(run).rejects.toMatchObject({ refusal: { code: "helper_protocol_mismatch" } });
  }, 30_000);

  it("does not start anything when the environment cannot be built", async () => {
    const spawn = jest.fn();
    const env = process.platform === "win32" ? { Path: "C:\\Windows" } : new Proxy({}, { ownKeys: () => { throw new Error("broken"); } });
    await expect(spawnHelper(helper({ protocol: 1, rules: ["read-only"] }), { env, spawn })).rejects.toMatchObject({ refusal: { code: "helper_env_refused" } });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("does not start a binary whose digest does not match", async () => {
    const spawn = jest.fn();
    const spec = { ...helper({ protocol: 1, rules: ["read-only"] }), binary: { kind: "pinned" as const, sha384: sha384("not node") } };
    await expect(spawnHelper(spec, { env: parent, spawn })).rejects.toMatchObject({ refusal: { code: "digest_mismatch" } });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("passes no shell and only the built environment to spawn", async () => {
    const spawn = jest.fn(() => ({ kill: jest.fn() }));
    await spawnHelper({ ...helper({}), handshake: undefined }, { env: parent, spawn: spawn as never });
    const options = (spawn.mock.calls[0] as unknown as [string, string[], { shell: boolean; env: Record<string, string> }])[2];
    expect(options.shell).toBe(false);
    expect(Object.values(options.env)).not.toContain(SECRET);
  });
});
