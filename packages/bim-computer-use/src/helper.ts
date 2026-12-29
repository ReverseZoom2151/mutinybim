// SPDX-License-Identifier: Apache-2.0
//
// One way to start every helper process (#3510). A helper is any program the driver starts: the fresh browser today,
// later a desktop helper. `spawnHelper` is the only place that calls `spawn`, and it always:
//
// - builds the child's environment from a short allow-list plus telemetry-off variables, so model keys, signing keys
//   and tokens in our own environment never reach the helper. If that environment cannot be built, nothing starts:
//   there is no fallback to the parent's environment;
// - checks a pinned helper's file against its committed sha384 digest before it runs (the browser already on the
//   machine is the one unpinned kind, and it is named as such);
// - passes fixed arguments with no shell;
// - for a helper that speaks JSON lines on stdin and stdout, reads its first line and refuses unless the protocol
//   version and the list of rules it implements match exactly;
// - returns a trace record with the helper's name, version, digest and the names, never the values, of the variables
//   it passed.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createInterface, type Interface } from "node:readline";
import { PassThrough, type Readable } from "node:stream";
import { z } from "zod";
import { type Allowed } from "./guards";
import { refuse, RefusedError, type Refusal } from "./refusal";
import { sha384 } from "./trace";

/**
 * Variables a helper may inherit, by platform: system paths, the temp folder and the locale, and on Linux the display
 * a desktop helper draws to. Nothing else passes through. Windows names match without regard to case, as Windows does.
 */
export const HELPER_ENV_ALLOW: Readonly<Record<"win32" | "posix", readonly string[]>> = {
  win32: ["SystemRoot", "SystemDrive", "windir", "PATH", "PATHEXT", "TEMP", "TMP", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE"],
  posix: ["PATH", "TMPDIR", "LANG", "LC_ALL", "LC_CTYPE", "TZ", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR"],
};

/** Variables without which the platform's own programs do not run. A missing one means the environment cannot be built. */
export const HELPER_ENV_REQUIRED: Readonly<Record<"win32" | "posix", readonly string[]>> = {
  win32: ["SystemRoot"],
  posix: [],
};

/** Set for every helper, whatever its own telemetry variables are. */
export const TELEMETRY_OFF: Readonly<Record<string, string>> = { DO_NOT_TRACK: "1" };

/** A name that looks like it holds a secret. A helper's own telemetry-off variables may never use one. */
const SECRET_NAME = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE|SESSION/i;
const VARIABLE_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

/** Which binary runs: one pinned by a committed sha384 digest, or the browser already on the machine. */
export type HelperBinary = { readonly kind: "pinned"; readonly sha384: string } | { readonly kind: "system-browser" };

export interface HelperHandshake {
  /** The protocol version the driver speaks. The helper must report exactly this. */
  readonly protocol: number;
  /** The rules the helper must say it implements: no more, no fewer. */
  readonly rules: readonly string[];
  readonly timeoutMs?: number;
}

export interface HelperSpec {
  readonly name: string;
  /** The version we expect, recorded in the trace. For the system browser, what it reported once known. */
  readonly version: string;
  /** An absolute path to the program. */
  readonly executable: string;
  readonly binary: HelperBinary;
  /** Fixed arguments, passed as they are with no shell. */
  readonly args: readonly string[];
  /** The helper's working folder: inside the run's temp folder. */
  readonly cwd: string;
  /** The helper's own telemetry-off variables, added to `DO_NOT_TRACK=1`. */
  readonly telemetryOff?: Readonly<Record<string, string>>;
  /** Present for a helper that speaks JSON lines on stdin and stdout; absent for the browser, whose streams are ignored. */
  readonly handshake?: HelperHandshake;
}

/** What the trace records about a started helper. Variable names only, never values. */
export interface HelperTrace {
  readonly name: string;
  readonly version: string;
  readonly binary: HelperBinary["kind"];
  readonly sha384: string | null;
  readonly passed: readonly string[];
}

export interface StartedHelper {
  readonly child: ChildProcess;
  readonly trace: HelperTrace;
  /** The helper's remaining stdout lines after the handshake, or null when it has no handshake. */
  readonly lines: Interface | null;
}

/** Seams for tests. Production code uses the defaults. */
export interface HelperDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly readFile?: (file: string) => Uint8Array;
  readonly spawn?: (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
}

const platformKey = (platform: NodeJS.Platform): "win32" | "posix" => (platform === "win32" ? "win32" : "posix");

/**
 * The child's whole environment. Fails closed: any problem, including an exception while reading our own environment,
 * is a refusal, never a quiet fallback to `process.env`.
 */
export function buildHelperEnv(
  parent: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  telemetryOff: Readonly<Record<string, string>> = {},
): Allowed<{ env: Record<string, string>; passed: string[] }> | Refusal {
  try {
    const key = platformKey(platform);
    const fold = key === "win32" ? (name: string) => name.toUpperCase() : (name: string) => name;
    const allow = new Map(HELPER_ENV_ALLOW[key].map((name) => [fold(name), name]));
    const env: Record<string, string> = {};
    for (const [name, value] of Object.entries(parent)) {
      const canonical = allow.get(fold(name));
      if (canonical === undefined || typeof value !== "string" || canonical in env) continue;
      if (value.includes("\0")) return refuse("helper_env_refused", `the variable ${canonical} holds a NUL character`);
      env[canonical] = value;
    }
    for (const name of HELPER_ENV_REQUIRED[key]) {
      if (!(name in env)) return refuse("helper_env_refused", `the variable ${name} is not set, so the helper's environment cannot be built`);
    }
    for (const [name, value] of Object.entries({ ...telemetryOff, ...TELEMETRY_OFF })) {
      if (!VARIABLE_NAME.test(name)) return refuse("helper_env_refused", `the telemetry variable name ${JSON.stringify(name)} is not an upper-case name`);
      if (SECRET_NAME.test(name)) return refuse("helper_env_refused", `the telemetry variable ${name} looks like it holds a secret`);
      if (allow.has(fold(name))) {
        return refuse("helper_env_refused", `the telemetry variable ${name} would replace an allow-listed variable`);
      }
      if (typeof value !== "string" || value.length > 64 || value.includes("\0")) {
        return refuse("helper_env_refused", `the telemetry variable ${name} has a value that is not a short string`);
      }
      env[name] = value;
    }
    return { ok: true, env, passed: Object.keys(env).sort() };
  } catch {
    return refuse("helper_env_refused", "our own environment could not be read, so the helper does not start");
  }
}

/** Refuses unless the file's sha384 digest is the pinned one. The detail says how to fix it. */
export function checkHelperDigest(file: string, expected: string, readFile: (file: string) => Uint8Array = readFileSync): Allowed<{ sha384: string }> | Refusal {
  if (!/^[0-9a-f]{96}$/.test(expected)) return refuse("digest_mismatch", "the pinned digest is not a lower-case sha384 hex digest");
  let bytes: Uint8Array;
  try {
    bytes = readFile(file);
  } catch {
    return refuse("digest_mismatch", `the helper file ${path.basename(file)} could not be read, so its digest cannot be checked`);
  }
  const actual = sha384(bytes);
  if (actual !== expected) {
    return refuse(
      "digest_mismatch",
      `the helper file ${path.basename(file)} has sha384 ${actual.slice(0, 16)}…, not the pinned ${expected.slice(0, 16)}…; reinstall the pinned version, or update the committed digest in the same change that upgrades the helper`,
    );
  }
  return { ok: true, sha384: actual };
}

const handshakeLine = z.looseObject({ protocol: z.number().int(), rules: z.array(z.string()) });

/** Checks a helper's first stdout line against what the driver expects. */
export function checkHandshake(line: string, expected: HelperHandshake): Allowed<object> | Refusal {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return refuse("helper_protocol_mismatch", "the helper's first line is not JSON");
  }
  const parsed = handshakeLine.safeParse(value);
  if (!parsed.success) return refuse("helper_protocol_mismatch", "the helper's first line has no protocol version and rule list");
  if (parsed.data.protocol !== expected.protocol) {
    return refuse("helper_protocol_mismatch", `the helper speaks protocol ${parsed.data.protocol}, not ${expected.protocol}`);
  }
  const want = [...new Set(expected.rules)].sort();
  const got = [...new Set(parsed.data.rules)].sort();
  const missing = want.filter((rule) => !got.includes(rule));
  const extra = got.filter((rule) => !want.includes(rule));
  if (missing.length || extra.length) {
    const parts = [missing.length ? `missing ${missing.join(", ")}` : "", extra.length ? `unexpected ${extra.join(", ")}` : ""].filter(Boolean);
    return refuse("helper_protocol_mismatch", `the helper's rule list does not match (${parts.join("; ")})`);
  }
  return { ok: true };
}

/** The checks that need no process: what would run, with what. A refusal here means nothing was started. */
export function prepareHelper(spec: HelperSpec, deps: HelperDeps = {}): Allowed<{ env: Record<string, string>; trace: HelperTrace }> | Refusal {
  const platform = deps.platform ?? process.platform;
  const paths = platform === "win32" ? path.win32 : path.posix;
  if (!paths.isAbsolute(spec.executable)) return refuse("helper_launch_refused", "the helper's program is not an absolute path");
  if (platform === "win32" && /\.(bat|cmd)$/i.test(spec.executable)) return refuse("helper_launch_refused", "a batch file runs through a shell, so it cannot be a helper");
  if (spec.args.some((arg) => arg.includes("\0"))) return refuse("helper_launch_refused", "a helper argument holds a NUL character");
  let digest: string | null = null;
  if (spec.binary.kind === "pinned") {
    const checked = checkHelperDigest(spec.executable, spec.binary.sha384, deps.readFile);
    if (!checked.ok) return checked;
    digest = checked.sha384;
  }
  const built = buildHelperEnv(deps.env ?? process.env, platform, spec.telemetryOff);
  if (!built.ok) return built;
  return { ok: true, env: built.env, trace: { name: spec.name, version: spec.version, binary: spec.binary.kind, sha384: digest, passed: built.passed } };
}

/** The most a helper may write before its handshake line ends. */
const HANDSHAKE_MAX_BYTES = 64 * 1024;

/**
 * Reads the helper's first stdout line, then hands every later byte to `rest` so nothing after the handshake is lost.
 * Null when the helper stops, the time runs out or the line is too long.
 */
function firstLine(stdout: Readable, rest: PassThrough, child: ChildProcess, timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let buffer = "";
    const finish = (value: string | null) => {
      clearTimeout(timer);
      stdout.off("data", onData);
      child.off("exit", onExit);
      resolve(value);
    };
    const onData = (chunk: string) => {
      buffer += chunk;
      const end = buffer.indexOf("\n");
      if (end < 0) {
        if (buffer.length > HANDSHAKE_MAX_BYTES) finish(null);
        return;
      }
      finish(buffer.slice(0, end).replace(/\r$/, ""));
      rest.write(buffer.slice(end + 1));
      stdout.pipe(rest);
    };
    const onExit = () => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    stdout.setEncoding("utf8");
    stdout.on("data", onData);
    child.once("exit", onExit);
  });
}

/**
 * Starts a helper. Throws `RefusedError` when a check refuses (nothing is started, or the started helper is stopped
 * before anything is sent to it) and `Error` when the program cannot be started at all.
 */
export async function spawnHelper(spec: HelperSpec, deps: HelperDeps = {}): Promise<StartedHelper> {
  const prepared = prepareHelper(spec, deps);
  if (!prepared.ok) throw new RefusedError(prepared);
  const spawn = deps.spawn ?? nodeSpawn;
  const child = spawn(spec.executable, [...spec.args], {
    cwd: spec.cwd,
    env: prepared.env,
    shell: false,
    windowsHide: true,
    windowsVerbatimArguments: false,
    stdio: spec.handshake ? ["pipe", "pipe", "ignore"] : "ignore",
  });
  if (!spec.handshake) return { child, trace: prepared.trace, lines: null };
  if (!child.stdout) {
    child.kill();
    throw new RefusedError(refuse("helper_protocol_mismatch", "the helper has no standard output to speak on"));
  }
  const rest = new PassThrough();
  const line = await firstLine(child.stdout, rest, child, spec.handshake.timeoutMs ?? 5_000);
  const checked = line === null ? refuse("helper_protocol_mismatch", "the helper gave no handshake line before it stopped or the time ran out") : checkHandshake(line, spec.handshake);
  if (!checked.ok) {
    child.stdout.unpipe(rest);
    rest.destroy();
    child.kill();
    throw new RefusedError(checked);
  }
  return { child, trace: prepared.trace, lines: createInterface({ input: rest }) };
}
