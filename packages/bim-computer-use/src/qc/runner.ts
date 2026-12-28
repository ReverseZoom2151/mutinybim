// SPDX-License-Identifier: Apache-2.0
//
// The read-only visual QC run (#3447): open one sheet of a local editor model in a fresh headless browser, look at it
// in light and dark at two widths, run the checks, and write a report and a trace to a private temp folder. It does
// not click, type or call a model. The colour scheme is changed by emulating the browser's preference, which the
// editor's default "computer's setting" follows, so no toggle is touched.

import { BrowserDriver, findBrowser, type DriverEvent, type Observation } from "../cdp/browser";
import { checkPageUrl, normalizeAllowedHost } from "../guards";
import { checkAction, createPolicy, DEFAULT_LIMITS, type Policy } from "../policy";
import { scrubSecrets } from "../redact";
import { RefusedError, refuse, type Refusal } from "../refusal";
import { TraceWriter } from "../trace";
import { checkColourSource, checkControlContrast, checkPaper, checkUnnamedControls, type CheckResult } from "./checks";
import { pageSnapshot, READY_SCRIPT, readyState, SETTLE_SCRIPT, SNAPSHOT_SCRIPT, type Rect } from "./page-scripts";
import { overallOutcome, QC_REPORT_VERSION, type QcReport } from "./report";

export interface QcOptions {
  /** The editor model page, for example `http://127.0.0.1:3197/m/showcase-demo`. Loopback only. */
  readonly url: string;
  /** The sheet number, for example `C-104`. */
  readonly sheet: string;
  readonly widths?: readonly number[];
  readonly height?: number;
  /** A Chrome or Edge executable. Defaults to `findBrowser()`. */
  readonly browser?: string;
  readonly readyTimeoutMs?: number;
  /** Where the private session folder is made. Defaults to the system temp folder. */
  readonly parent?: string;
  readonly log?: (line: string) => void;
}

export interface QcRun {
  readonly outcome: QcReport["outcome"];
  /** The private session folder holding trace.jsonl, report.json and the captures, if one was made. */
  readonly dir: string | null;
  readonly report: QcReport | null;
  readonly refusal?: Refusal;
}

const SCHEMES = ["light", "dark"] as const;
const SHEET_NUMBER = /^[A-Z]{1,3}-\d{1,4}[A-Z]?$/;
const MODEL_PATH = /^\/m\/[A-Za-z0-9_-]+\/?$/;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The page the run opens, or a refusal. Only an editor model page on loopback http. */
export function qcTarget(url: string, sheet: string): { ok: true; page: URL; policy: Policy } | Refusal {
  if (!SHEET_NUMBER.test(sheet)) return refuse("bad_url", "the sheet number should look like C-104");
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return refuse("bad_url", "the editor address could not be read as a URL");
  }
  if (parsed.protocol !== "http:") return refuse("scheme_not_allowed", "the editor address must be http on loopback");
  const host = normalizeAllowedHost(`${parsed.hostname}:${parsed.port || "80"}`);
  if (!host.ok) return host;
  const created = createPolicy({ mode: "read-only", allowedHosts: [host.host], limits: DEFAULT_LIMITS });
  if (!created.ok) return created;
  const page = checkPageUrl(url, created.policy.allowedHosts);
  if (!page.ok) return page;
  if (!MODEL_PATH.test(page.url.pathname)) return refuse("bad_url", "the address must be an editor model page, /m/<model>");
  const target = new URL(page.url.href);
  target.search = "";
  target.hash = "";
  target.searchParams.set("view", "sheet");
  target.searchParams.set("sheet", sheet);
  return { ok: true, page: target, policy: created.policy };
}

const intersect = (rect: Rect, width: number, height: number) => {
  const x = Math.max(0, rect.x);
  const y = Math.max(0, rect.y);
  const w = Math.min(width, rect.x + rect.width) - x;
  const h = Math.min(height, rect.y + rect.height) - y;
  return w >= 4 && h >= 4 ? { x, y, width: w, height: h } : null;
};

export async function runQc(options: QcOptions): Promise<QcRun> {
  const log = options.log ?? (() => undefined);
  const widths = options.widths ?? [1600, 1024];
  const height = options.height ?? 1000;
  const target = qcTarget(options.url, options.sheet);
  if (!target.ok) return { outcome: "error", dir: null, report: null, refusal: target };
  const { page, policy } = target;

  const trace = TraceWriter.open({ keepCaptures: true, ...(options.parent ? { parent: options.parent } : {}) });
  if (!(trace instanceof TraceWriter)) return { outcome: "error", dir: null, report: null, refusal: trace };
  log(`trace folder: ${trace.dir}`);

  const startedAt = new Date();
  const captures: QcReport["captures"] = [];
  const checks: QcReport["checks"] = [];
  const notChecked: QcReport["notChecked"] = [];
  const refusals: QcReport["refusals"] = [];
  const onRefusal = (refusal: Refusal) => {
    refusals.push({ code: refusal.code, detail: refusal.detail });
    trace.record({ kind: "refusal", code: refusal.code, effect: refusal.effect, detail: refusal.detail });
  };
  const onEvent = (event: DriverEvent) => {
    if (event.refusal) {
      refusals.push({ code: event.refusal.code, detail: event.refusal.detail });
      trace.record({ kind: "refusal", code: event.refusal.code, effect: event.refusal.effect, detail: event.refusal.detail, ...(event.url ? { url: event.url } : {}) });
    } else if (event.note) {
      trace.record({ kind: "note", detail: event.note });
    }
  };

  trace.record({ kind: "env", tool: "bim-computer-use qc", mode: policy.mode, policyDigest: policy.digest, pageUrl: page.href, sheet: options.sheet, widths: [...widths], platform: process.platform });

  let browserProduct = "none";
  let driver: BrowserDriver | null = null;
  let failed = false;
  try {
    const executable = options.browser ?? (() => {
      const found = findBrowser();
      return found.state === "known" ? found.value : null;
    })();
    if (!executable) {
      notChecked.push({ what: "everything", why: "no local Chrome or Edge was found; set MUTINY_CU_BROWSER to one (the run never downloads a browser)" });
      failed = true;
    } else {
      driver = await BrowserDriver.launch({ executable, allowedHosts: policy.allowedHosts, onEvent });
      browserProduct = driver.product;
      log(`browser: ${browserProduct}`);
      await driver.setViewport(widths[0] ?? 1600, height);
      await driver.setColorScheme("light");
      await driver.navigate(page.href);
      const ready = await waitReady(driver, options.readyTimeoutMs ?? 120_000);
      if (!ready.saved) notChecked.push({ what: "save state", why: "the editor never showed \"All changes saved\" before the time limit; captures may show a loading page" });
      if (!ready.paper) notChecked.push({ what: "sheet", why: `sheet ${options.sheet} was not on the page before the time limit` });
      trace.record({ kind: "ready", saved: ready.saved, paper: ready.paper });

      let steps = 0;
      const sessionStart = Date.now();
      for (const scheme of SCHEMES) {
        await driver.setColorScheme(scheme);
        for (const width of widths) {
          await driver.setViewport(width, height);
          await driver.evaluateIsolated(SETTLE_SCRIPT, 15_000).catch(() => undefined);
          const decision = checkAction(policy, { steps, startedAt: sessionStart, now: Date.now() }, { action: "look", pageHost: await driver.pageHost() });
          if (!decision.ok) {
            onRefusal(decision);
            notChecked.push({ what: `${scheme} at ${width} px`, why: `the look was refused (${decision.code})` });
            continue;
          }
          steps += 1;
          const look = await driver.look();
          log(`look ${scheme} ${width}px: ${look.captureId}`);
          await recordLook(driver, trace, look, scheme, width, captures, checks, notChecked);
        }
      }
    }
  } catch (error) {
    failed = true;
    if (error instanceof RefusedError) onRefusal(error.refusal);
    notChecked.push({ what: "the rest of the run", why: error instanceof RefusedError ? `refused: ${error.refusal.code}` : `the browser run stopped (${error instanceof Error ? error.name : "error"})` });
    trace.record({ kind: "error", errorType: error instanceof Error ? error.name : "unknown" });
  } finally {
    await driver?.close().catch(() => undefined);
  }

  const outcome: QcReport["outcome"] = failed ? "error" : overallOutcome(checks.map((check) => check.status));
  const report: QcReport = {
    version: QC_REPORT_VERSION,
    tool: "bim-computer-use qc",
    mode: "read-only",
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    target: { page: `${page.origin}${page.pathname}`, sheet: options.sheet },
    browser: browserProduct,
    policyDigest: policy.digest,
    outcome,
    captures,
    checks,
    notChecked,
    pageErrors: (driver?.errors ?? []).map((error) => ({ source: error.source, text: scrubSecrets(error.text) })),
    refusals,
  };
  const written = trace.writeFile("report.json", `${JSON.stringify(report, null, 2)}\n`);
  if (written) notChecked.push({ what: "report", why: written.detail });
  trace.record({ kind: "outcome", outcome, checks: checks.length, pageErrors: report.pageErrors.length });
  trace.close(outcome);
  return { outcome, dir: trace.dir, report };
}

async function waitReady(driver: BrowserDriver, timeoutMs: number): Promise<{ saved: boolean; paper: boolean }> {
  const deadline = Date.now() + timeoutMs;
  let last = { saved: false, paper: false };
  while (Date.now() < deadline) {
    const state = readyState.safeParse(await driver.evaluateIsolated(READY_SCRIPT, 5_000).catch(() => null));
    if (state.success) {
      last = { saved: state.data.saved, paper: state.data.paper };
      if (last.saved && last.paper) return last;
    }
    await sleep(500);
  }
  return last;
}

async function recordLook(
  driver: BrowserDriver,
  trace: TraceWriter,
  look: Observation,
  scheme: "light" | "dark",
  width: number,
  captures: QcReport["captures"],
  checks: QcReport["checks"],
  notChecked: QcReport["notChecked"],
): Promise<void> {
  const shot = trace.putBlob(look.screenshot, "png");
  const tree = trace.putBlob(Buffer.from(JSON.stringify(look.tree.nodes)), "json");
  const addCapture = (part: "viewport" | "toolbar" | "paper", stored: typeof shot) => {
    if ("ok" in stored) return notChecked.push({ what: `${part} capture, ${scheme} at ${width} px`, why: stored.detail });
    return captures.push({ captureId: look.captureId, scheme, width, part, file: stored.file ?? null, sha384: stored.sha384, bytes: stored.bytes });
  };
  addCapture("viewport", shot);
  trace.record({
    kind: "look", action: "look", capture: look.captureId, scheme, width, url: look.frame.url, navigations: look.frame.navigations,
    screenshotSha384: "ok" in shot ? null : shot.sha384, treeSha384: "ok" in tree ? null : tree.sha384,
    treeNodes: look.tree.nodes.length, complete: look.tree.complete, stopReason: look.tree.stopReason,
  });

  const results: CheckResult[] = [checkUnnamedControls(look.tree)];
  const snapshot = pageSnapshot.safeParse(await driver.evaluateIsolated(SNAPSHOT_SCRIPT, 20_000).catch(() => null));
  if (!snapshot.success) {
    notChecked.push({ what: `contrast, colour source and paper, ${scheme} at ${width} px`, why: "the page snapshot could not be read" });
    for (const id of ["control-contrast", "colour-source", "paper-black-on-white"] as const) {
      results.push({ id, status: "unknown", summary: "the page snapshot could not be read", findings: [], notRead: "page snapshot" });
    }
  } else {
    const data = snapshot.data;
    results.push(checkControlContrast(data.controls, data.controlsCapped), checkColourSource(data.inline, data.styledCapped), checkPaper(data.paper));
    for (const [part, rect] of [["toolbar", data.toolbar], ["paper", data.paper.state === "known" ? data.paper.rect : null]] as const) {
      const clip = rect ? intersect(rect, data.viewport.width, data.viewport.height) : null;
      if (!clip) {
        notChecked.push({ what: `${part} capture, ${scheme} at ${width} px`, why: `no visible ${part} on the page` });
        continue;
      }
      addCapture(part, trace.putBlob(await driver.screenshot(clip), "png"));
    }
  }
  for (const result of results) {
    checks.push({ id: result.id, scheme, width, status: result.status, summary: result.summary, findings: result.findings.map((finding) => ({ ...finding })), ...(result.notRead ? { notRead: result.notRead } : {}) });
    trace.record({ kind: "check", check: result.id, scheme, width, status: result.status, findingCount: result.findings.length });
  }
}
