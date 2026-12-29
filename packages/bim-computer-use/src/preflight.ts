// SPDX-License-Identifier: Apache-2.0
//
// Preflight (#3521): says once, before a run, whether screen work can run on this machine, instead of a run failing
// halfway with a vague error or a trace full of refusals. It is read-only: it starts and closes a browser with an
// empty profile, opens a throwaway loopback server, makes and removes one private temp folder, and builds the policy.
// It grants nothing and touches no model. The report holds no screen content, no paths and no secrets.
//
// Rollup: a core check that does not pass makes the report `failed` (a run stops before it starts). A mode check that
// does not pass makes it `degraded`: that mode is unavailable, the rest can run. An `unknown` never counts as a pass
// (#3498). Readers accept check names and scopes they do not know, so new checks are not breaking.

import { writeFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { BrowserDriver, findBrowser } from "./cdp/browser";
import { saidYes, type CheckStatus, type Evidence } from "./evidence";
import { insideSourceTree } from "./paths";
import { createPolicy, DEFAULT_LIMITS } from "./policy";
import { createPrivateFolder } from "./private-folder";

export const PREFLIGHT_SCHEMA_VERSION = 1;

export type PreflightStatus = "ok" | "degraded" | "failed";

export interface PreflightCheck {
  /** A stable id, for example `browser`. An open list: readers keep names they do not know. */
  readonly name: string;
  /** `core` checks gate every run; any other scope names one mode (interact, agent, desktop) that a failure disables. */
  readonly scope: string;
  readonly status: CheckStatus;
  /** Our own words. Never page text, a path or a secret. */
  readonly detail: string;
  readonly hint?: string;
}

export interface PreflightReport {
  readonly schemaVersion: typeof PREFLIGHT_SCHEMA_VERSION;
  readonly tool: "bim-computer-use preflight";
  readonly status: PreflightStatus;
  readonly checkedAt: string;
  readonly platform: string;
  /** sha384 of the policy the run would use, when it loaded. */
  readonly policyDigest: string | null;
  readonly checks: readonly PreflightCheck[];
}

/** Core checks fail the report; anything else degrades it. No checks at all is no evidence, so it fails. */
export function preflightStatus(checks: readonly Pick<PreflightCheck, "scope" | "status">[]): PreflightStatus {
  if (checks.length === 0) return "failed";
  if (checks.some((check) => check.scope === "core" && check.status !== "pass")) return "failed";
  if (checks.some((check) => check.status !== "pass")) return "degraded";
  return "ok";
}

const preflightCheck: z.ZodType<PreflightCheck> = z.looseObject({
  name: z.string().min(1),
  scope: z.string().min(1),
  status: z.enum(["pass", "fail", "unknown"]),
  detail: z.string(),
  hint: z.string().optional(),
});

const preflightReportSchema: z.ZodType<PreflightReport> = z.looseObject({
  schemaVersion: z.literal(PREFLIGHT_SCHEMA_VERSION),
  tool: z.literal("bim-computer-use preflight"),
  status: z.enum(["ok", "degraded", "failed"]),
  checkedAt: z.string(),
  platform: z.string(),
  policyDigest: z.string().regex(/^[0-9a-f]{96}$/).nullable(),
  checks: z.array(preflightCheck),
});

/**
 * Reads a saved or piped report. The rollup is worked out again from the checks, so a report whose `status` claims
 * more than its checks show is refused rather than trusted.
 */
export function readPreflightReport(value: unknown): { ok: true; report: PreflightReport } | { ok: false; why: string } {
  const parsed = preflightReportSchema.safeParse(value);
  if (!parsed.success) return { ok: false, why: "the preflight report is not a version 1 report" };
  if (preflightStatus(parsed.data.checks) !== parsed.data.status) return { ok: false, why: "the preflight report's status does not match its checks" };
  return { ok: true, report: parsed.data };
}

const pass = (name: string, detail: string): PreflightCheck => ({ name, scope: "core", status: "pass", detail });
const notPass = (name: string, status: "fail" | "unknown", detail: string, hint: string): PreflightCheck => ({ name, scope: "core", status, detail, hint });

/** What `Browser.getVersion` says, kept only if it looks like `Name/1.2.3.4`. It is outside data. */
const BROWSER_PRODUCT = /^[A-Za-z]{1,32}\/\d{1,5}(\.\d{1,6}){0,3}$/;

export interface StartedBrowser {
  readonly product: string;
  close(): Promise<void>;
}

export interface BrowserCheckOptions {
  readonly find?: () => Evidence<string>;
  /** Starts the browser headless with a fresh empty profile and connects to it. Defaults to the package's driver. */
  readonly start?: (executable: string) => Promise<StartedBrowser>;
}

const startDriver = (executable: string): Promise<StartedBrowser> =>
  // The driver never navigates here; the allowed host only satisfies its loopback-only launch contract.
  BrowserDriver.launch({ executable, allowedHosts: ["127.0.0.1:9"], onEvent: () => undefined, timeoutMs: 20_000 });

/** A local Chrome or Edge is found, starts headless with a fresh profile, answers over loopback and closes. */
export async function checkBrowser(options: BrowserCheckOptions = {}): Promise<PreflightCheck> {
  const name = "browser";
  const found = (options.find ?? findBrowser)();
  if (found.state === "absent") return notPass(name, "fail", "no local Chrome or Edge was found", "Install Chrome or Edge, or set MUTINY_CU_BROWSER to one. The run never downloads a browser.");
  if (found.state === "unknown") return notPass(name, "unknown", `the browser setting could not be used (${found.reason})`, "Set MUTINY_CU_BROWSER to a Chrome or Edge executable that exists.");
  let started: StartedBrowser;
  try {
    started = await (options.start ?? startDriver)(found.value);
  } catch {
    return notPass(name, "fail", "the browser was found but did not start headless with a fresh profile", "Check that a policy does not block headless or remote-debugging starts, and that the temp folder is writable.");
  }
  const product = typeof started.product === "string" && BROWSER_PRODUCT.test(started.product) ? started.product : null;
  try {
    await started.close();
  } catch {
    return notPass(name, "unknown", "the browser started but did not close cleanly", "Close any stray headless browser and run preflight again.");
  }
  return pass(name, product ? `started and closed headless with a fresh profile (${product})` : "started and closed headless with a fresh profile; its version was not readable");
}

export interface LoopbackCheckOptions {
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** A throwaway server on 127.0.0.1 answers a request made to it. Proves loopback is not blocked. */
export async function checkLoopback(options: LoopbackCheckOptions = {}): Promise<PreflightCheck> {
  const name = "loopback";
  const token = `mutiny-preflight-${Math.random().toString(36).slice(2)}`;
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end(token);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });
  } catch {
    return notPass(name, "fail", "a local server could not listen on 127.0.0.1", "Check that loopback networking is enabled and not blocked by a firewall policy.");
  }
  try {
    const { port } = server.address() as AddressInfo;
    const response = await (options.fetch ?? fetch)(`http://127.0.0.1:${port}/`, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(options.timeoutMs ?? 5_000) });
    const text = response.ok ? await response.text() : "";
    return text === token
      ? pass(name, "a local server on 127.0.0.1 answered")
      : notPass(name, "fail", "a local server on 127.0.0.1 gave the wrong answer", "Check for a proxy or security tool that intercepts loopback traffic.");
  } catch {
    return notPass(name, "fail", "a local server on 127.0.0.1 could not be reached", "Check for a proxy setting or firewall policy that blocks loopback traffic.");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

export interface TraceFolderCheckOptions {
  readonly parent?: string;
  readonly inside?: (dir: string) => boolean;
  readonly create?: typeof createPrivateFolder;
}

/** A private folder can be made under the temp folder (or `parent`), outside any source tree, and written to. */
export function checkTraceFolder(options: TraceFolderCheckOptions = {}): PreflightCheck {
  const name = "trace-folder";
  const parent = options.parent ?? tmpdir();
  if ((options.inside ?? insideSourceTree)(parent)) {
    return notPass(name, "fail", "the trace folder would be inside a source tree", "Point TEMP or --parent at a folder outside any git checkout.");
  }
  let dir: string | null = null;
  try {
    const folder = (options.create ?? createPrivateFolder)("mutiny-cu-preflight-", parent);
    dir = folder.dir;
    if (!saidYes(folder.private)) {
      return folder.private.state === "unknown"
        ? notPass(name, "unknown", "a trace folder was made but could not be shown to be private", "Check that the access list of the temp folder can be read and set.")
        : notPass(name, "fail", "a trace folder was made but others can read it", "Use a temp folder that only you can read.");
    }
    writeFileSync(path.join(dir, "probe"), "preflight\n", { flag: "wx" });
    return pass(name, "a private trace folder could be made and written outside any source tree");
  } catch {
    return notPass(name, "fail", "a trace folder could not be made or written", "Check that the temp folder exists, is writable and has free space.");
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

/** The policy loads and has a sha384 digest. The digest is the one the run will record in its trace. */
export function checkPolicy(input: unknown): { check: PreflightCheck; digest: string | null } {
  const name = "policy";
  const created = createPolicy(input);
  if (!created.ok) return { check: notPass(name, "fail", `the policy did not load (${created.code})`, created.detail), digest: null };
  return { check: pass(name, `loaded ${created.policy.mode} policy, sha384 ${created.policy.digest}`), digest: created.policy.digest };
}

/** The read-only policy a run on `url` uses: the same input `qcTarget` builds, so the digests match. */
export function policyInputFor(url: string): unknown {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { unreadableUrl: true }; }
  return { mode: "read-only", allowedHosts: [`${parsed.hostname}:${parsed.port || "80"}`], limits: DEFAULT_LIMITS };
}

export interface PreflightOptions {
  /** The policy the run would use, as written. */
  readonly policy: unknown;
  readonly browser?: BrowserCheckOptions;
  readonly loopback?: LoopbackCheckOptions;
  readonly traceFolder?: TraceFolderCheckOptions;
  /** Mode checks, added by later slices. Their failure degrades the report and disables only that mode. */
  readonly modeChecks?: readonly (() => Promise<PreflightCheck>)[];
  readonly now?: () => Date;
}

/** Runs every core check, then any mode checks, and rolls them up. Never throws for a check that fails. */
export async function runPreflight(options: PreflightOptions): Promise<PreflightReport> {
  const policy = checkPolicy(options.policy);
  const checks: PreflightCheck[] = [
    await checkBrowser(options.browser),
    await checkLoopback(options.loopback),
    checkTraceFolder(options.traceFolder),
    policy.check,
  ];
  for (const modeCheck of options.modeChecks ?? []) {
    try {
      checks.push(await modeCheck());
    } catch {
      checks.push({ name: "mode-check", scope: "mode", status: "unknown", detail: "a mode check stopped before it answered" });
    }
  }
  return {
    schemaVersion: PREFLIGHT_SCHEMA_VERSION,
    tool: "bim-computer-use preflight",
    status: preflightStatus(checks),
    checkedAt: (options.now ?? (() => new Date()))().toISOString(),
    platform: process.platform,
    policyDigest: policy.digest,
    checks,
  };
}

/** One line per check, for a terminal. */
export function preflightLines(report: PreflightReport): string[] {
  const lines = report.checks.map((check) => `${check.status.padEnd(7)} ${check.scope.padEnd(5)} ${check.name}: ${check.detail}${check.hint ? ` (${check.hint})` : ""}`);
  lines.push(`preflight: ${report.status}`);
  return lines;
}
