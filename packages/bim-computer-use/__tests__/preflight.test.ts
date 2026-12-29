/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
//
// Preflight (#3521) on fixed inputs: the rollup rules, each core check, and the report reader. No real browser is
// started here; the live suite covers that.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { findBrowser } from "../src/cdp/browser";
import { absent, known, unknown } from "../src/evidence";
import { DEFAULT_LIMITS } from "../src/policy";
import {
  checkBrowser, checkLoopback, checkPolicy, checkTraceFolder, policyInputFor, PREFLIGHT_SCHEMA_VERSION, preflightLines, preflightStatus,
  readPreflightReport, runPreflight, type PreflightCheck,
} from "../src/preflight";
import { qcTarget } from "../src/qc/runner";

const url = "http://127.0.0.1:3095/m/showcase-demo";
const check = (scope: string, status: PreflightCheck["status"]): PreflightCheck => ({ name: `${scope}-${status}`, scope, status, detail: "fixed" });
const browserOk = { find: () => known("/fake/chrome"), start: async () => ({ product: "HeadlessChrome/131.0.6778.86", close: async () => undefined }) };
let parent: string;
const notInside = () => false;

beforeEach(() => { parent = mkdtempSync(path.join(tmpdir(), "cu-preflight-")); });
afterEach(() => { rmSync(parent, { recursive: true, force: true }); });

describe("rollup", () => {
  it("is ok only when every check passes", () => {
    expect(preflightStatus([check("core", "pass"), check("interact", "pass")])).toBe("ok");
  });
  it("fails on any core check that fails or is unknown", () => {
    expect(preflightStatus([check("core", "pass"), check("core", "fail")])).toBe("failed");
    expect(preflightStatus([check("core", "unknown"), check("desktop", "pass")])).toBe("failed");
  });
  it("degrades on a mode check that does not pass, including a scope it does not know", () => {
    expect(preflightStatus([check("core", "pass"), check("desktop", "fail")])).toBe("degraded");
    expect(preflightStatus([check("core", "pass"), check("agent", "unknown")])).toBe("degraded");
    expect(preflightStatus([check("core", "pass"), check("some-future-mode", "fail")])).toBe("degraded");
  });
  it("fails with no checks at all, since nothing was shown", () => {
    expect(preflightStatus([])).toBe("failed");
  });
});

describe("browser check", () => {
  it("passes when the browser starts and closes, and keeps a well-formed version", async () => {
    const close = jest.fn(async () => undefined);
    const result = await checkBrowser({ ...browserOk, start: async () => ({ product: "HeadlessChrome/131.0.6778.86", close }) });
    expect(result).toMatchObject({ name: "browser", scope: "core", status: "pass" });
    expect(result.detail).toContain("HeadlessChrome/131.0.6778.86");
    expect(close).toHaveBeenCalledTimes(1);
  });
  it("drops a version string that is not Name/1.2.3, since it is outside data", async () => {
    const result = await checkBrowser({ find: browserOk.find, start: async () => ({ product: "Chrome/1 <script>C:\\Users\\x</script>", close: async () => undefined }) });
    expect(result.status).toBe("pass");
    expect(result.detail).toBe("started and closed headless with a fresh profile; its version was not readable");
  });
  it("fails with a hint when no browser is found, and never starts one", async () => {
    const start = jest.fn();
    const result = await checkBrowser({ find: () => absent(), start });
    expect(result).toMatchObject({ status: "fail", detail: "no local Chrome or Edge was found" });
    expect(result.hint).toContain("MUTINY_CU_BROWSER");
    expect(start).not.toHaveBeenCalled();
  });
  it("is unknown when the browser setting is unusable", async () => {
    expect((await checkBrowser({ find: () => unknown("MUTINY_CU_BROWSER names a file that does not exist") })).status).toBe("unknown");
  });
  it("fails when the browser does not start, without echoing the error", async () => {
    const result = await checkBrowser({ find: browserOk.find, start: async () => { throw new Error("SECRET_LAUNCH_ERROR at C:\\Users\\someone"); } });
    expect(result.status).toBe("fail");
    expect(JSON.stringify(result)).not.toMatch(/SECRET|Users/);
  });
  it("is unknown when the browser does not close", async () => {
    const result = await checkBrowser({ find: browserOk.find, start: async () => ({ product: "HeadlessChrome/131.0", close: async () => { throw new Error("stuck"); } }) });
    expect(result.status).toBe("unknown");
  });
});

describe("loopback check", () => {
  it("passes against a real throwaway server on 127.0.0.1", async () => {
    expect(await checkLoopback()).toMatchObject({ name: "loopback", scope: "core", status: "pass" });
  });
  it("fails when the request is blocked", async () => {
    const result = await checkLoopback({ fetch: async () => { throw new TypeError("fetch failed"); } });
    expect(result.status).toBe("fail");
    expect(result.hint).toBeDefined();
  });
  it("fails when something else answers in its place", async () => {
    const result = await checkLoopback({ fetch: async () => new Response("intercepted by a proxy") });
    expect(result).toMatchObject({ status: "fail", detail: "a local server on 127.0.0.1 gave the wrong answer" });
  });
});

describe("trace folder check", () => {
  it("passes for a private writable folder and leaves nothing behind", () => {
    const result = checkTraceFolder({ parent, inside: notInside, create: (prefix, at) => ({ dir: mkdtempSync(path.join(at ?? parent, prefix)), private: known(true) }) });
    expect(result).toMatchObject({ name: "trace-folder", status: "pass" });
    expect(readdirSync(parent)).toEqual([]);
  });
  it("fails inside a source tree before making anything", () => {
    const create = jest.fn();
    const result = checkTraceFolder({ parent, inside: () => true, create });
    expect(result.status).toBe("fail");
    expect(create).not.toHaveBeenCalled();
  });
  it("fails when others can read the folder, and is unknown when that cannot be shown, removing it either way", () => {
    const make = (privacy: ReturnType<typeof known<boolean>>) => (prefix: string, at?: string) => ({ dir: mkdtempSync(path.join(at ?? parent, prefix)), private: privacy });
    expect(checkTraceFolder({ parent, inside: notInside, create: make(known(false)) }).status).toBe("fail");
    expect(checkTraceFolder({ parent, inside: notInside, create: make(unknown("icacls could not be run")) }).status).toBe("unknown");
    expect(readdirSync(parent)).toEqual([]);
  });
  it("fails when the folder cannot be made, and names no path", () => {
    const result = checkTraceFolder({ parent, inside: notInside, create: () => { throw new Error(`ENOSPC ${parent}`); } });
    expect(result.status).toBe("fail");
    expect(JSON.stringify(result)).not.toContain(parent);
  });
});

describe("policy check", () => {
  it("prints the same sha384 digest the QC run records", () => {
    const { check: result, digest } = checkPolicy(policyInputFor(url));
    const target = qcTarget(url, "C-104");
    expect(result.status).toBe("pass");
    expect(target.ok && digest).toBe(target.ok ? target.policy.digest : "unreachable");
    expect(digest).toMatch(/^[0-9a-f]{96}$/);
    expect(result.detail).toContain(`sha384 ${digest}`);
  });
  it("fails for a remote host, an unreadable address or unknown fields", () => {
    expect(checkPolicy(policyInputFor("http://example.com:80/m/showcase-demo")).check.status).toBe("fail");
    expect(checkPolicy(policyInputFor("not a url")).check.status).toBe("fail");
    expect(checkPolicy({ mode: "read-only", allowedHosts: ["127.0.0.1:3095"], limits: DEFAULT_LIMITS, extra: 1 })).toMatchObject({ digest: null, check: { status: "fail" } });
  });
});

describe("report", () => {
  const options = () => ({ policy: policyInputFor(url), browser: browserOk, traceFolder: { parent, inside: notInside, create: (prefix: string, at?: string) => ({ dir: mkdtempSync(path.join(at ?? parent, prefix)), private: known(true) }) }, now: () => new Date("2026-12-29T00:00:00Z") });

  it("is a version 1 report with the four core checks and the policy digest", async () => {
    const report = await runPreflight(options());
    expect(report).toMatchObject({ schemaVersion: PREFLIGHT_SCHEMA_VERSION, status: "ok", checkedAt: "2026-12-29T00:00:00.000Z" });
    expect(report.checks.map((c) => c.name)).toEqual(["browser", "loopback", "trace-folder", "policy"]);
    expect(report.policyDigest).toMatch(/^[0-9a-f]{96}$/);
    expect(readPreflightReport(JSON.parse(JSON.stringify(report)))).toMatchObject({ ok: true });
    expect(preflightLines(report).at(-1)).toBe("preflight: ok");
  });

  it("fails once, with a hint, when a core check fails", async () => {
    const report = await runPreflight({ ...options(), browser: { find: () => absent() } });
    expect(report.status).toBe("failed");
    expect(report.checks.find((c) => c.name === "browser")?.hint).toContain("never downloads");
  });

  it("degrades for a mode check, and a mode check that throws counts as unknown", async () => {
    const report = await runPreflight({ ...options(), modeChecks: [async () => check("desktop", "fail"), async () => { throw new Error("boom"); }] });
    expect(report.status).toBe("degraded");
    expect(report.checks.slice(4).map((c) => c.status)).toEqual(["fail", "unknown"]);
  });

  it("holds no paths, even when the trace folder is under a named parent", async () => {
    const report = await runPreflight(options());
    expect(JSON.stringify(report)).not.toContain(parent);
    expect(JSON.stringify(report)).not.toContain(tmpdir());
    expect(existsSync(parent) && readdirSync(parent)).toEqual([]);
  });

  it("reader keeps unknown check names and fields, and refuses a status the checks do not support", async () => {
    const report = await runPreflight(options());
    const newer = { ...report, extra: "from a newer writer", checks: [...report.checks, { name: "gpu", scope: "core", status: "pass", detail: "x", weight: 2 }] };
    const read = readPreflightReport(newer);
    expect(read.ok && read.report.checks.map((c) => c.name)).toContain("gpu");
    const lying = { ...report, checks: [...report.checks.slice(1), { ...report.checks[0], status: "fail" }] };
    expect(readPreflightReport(lying)).toEqual({ ok: false, why: "the preflight report's status does not match its checks" });
    expect(readPreflightReport({ ...report, schemaVersion: 2 }).ok).toBe(false);
  });
});

describe("the qc command runs preflight first", () => {
  it("stops once with the report, before contacting any editor, when a core check fails", () => {
    const cli = path.join(__dirname, "..", "src", "cli.ts");
    const missing = path.join(parent, "chrome.exe");
    const run = spawnSync(process.execPath, ["--import", "tsx", cli, "qc", "--url", "http://127.0.0.1:3941/m/showcase-demo", "--sheet", "C-104"], {
      cwd: path.join(__dirname, "..", "..", ".."), env: { ...process.env, MUTINY_CU_BROWSER: missing }, encoding: "utf8", timeout: 60_000,
    });
    expect(run.status).toBe(3);
    expect(run.stdout).toContain("unknown core  browser: the browser setting could not be used");
    expect(run.stdout).toContain("preflight: failed");
    expect(run.stderr).toContain("refused: preflight failed");
    expect(run.stdout).not.toContain("trace folder:");
  }, 70_000);
});

const liveBrowser = findBrowser();
const live = liveBrowser.state === "known" && !(process.env.CI && process.env.MUTINY_CU_LIVE !== "1") ? it : it.skip;
live("starts and closes a real local browser headless with a fresh profile (skipped without one, or on CI unless MUTINY_CU_LIVE=1)", async () => {
  const result = await checkBrowser();
  expect(result).toMatchObject({ name: "browser", status: "pass" });
  expect(result.detail).toMatch(/^started and closed headless with a fresh profile/);
}, 60_000);
