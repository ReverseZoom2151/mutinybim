// SPDX-License-Identifier: Apache-2.0
//
// The read-only visual QC run (#3447): open one sheet of a local editor model in a fresh headless browser, look at it
// in light and dark at two widths, run the checks, and write a report and a trace to a private temp folder. It does
// not click, type or call a model. The colour scheme is changed by emulating the browser's preference, which the
// editor's default "computer's setting" follows, so no toggle is touched.

import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { insideSourceTree } from "../paths";
import { BrowserDriver, findBrowser, type DriverEvent, type Observation } from "../cdp/browser";
import { known, saidYes, unknown, type Evidence } from "../evidence";
import { MAX_TIMEOUT_MS, waitFor } from "../expect";
import { checkPageUrl, normalizeAllowedHost } from "../guards";
import { checkAction, createPolicy, DEFAULT_LIMITS, type Policy } from "../policy";
import { RefusedError, refuse, type Refusal } from "../refusal";
import { readBlob, TraceWriter } from "../trace";
import { checkColourSource, checkControlContrast, checkPaper, checkUnnamedControls, type CheckResult } from "./checks";
import { pageSnapshot, readyState, type Rect } from "./page-scripts";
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
const receipt = z.strictObject({
  run: z.uuid(), authority: z.literal("in-process"), model: z.literal("showcase-demo"),
  connections: z.number().int(), sheetId: z.string().min(1),
});
type Demo = z.infer<typeof receipt>;

async function verifyDemo(page: URL, previous?: Demo): Promise<Demo> {
  const endpoint = new URL("/debug/showcase-qc", page);
  endpoint.search = new URLSearchParams({ sheet: page.searchParams.get("sheet") ?? "" }).toString();
  try {
    const response = await fetch(endpoint, { redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (response.ok && !response.redirected && response.headers.get("content-type")?.startsWith("application/json")) {
      const proof = receipt.safeParse(await response.json());
      if (proof.success && (previous
        ? proof.data.connections === 1 && proof.data.run === previous.run && proof.data.sheetId === previous.sheetId
        : proof.data.connections === 0)) return proof.data;
    }
  } catch { /* No receipt is a refusal, without echoing a response or transport error. */ }
  throw new RefusedError(refuse("evidence_unknown", "Start an unused BIM_DEV_DISPOSABLE_QC=1 Showcase with the requested sheet on loopback."));
}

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
  if (page.url.hostname !== "127.0.0.1" || page.url.pathname !== "/m/showcase-demo") return refuse("bad_url", "only the disposable Showcase on 127.0.0.1 can be checked");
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
  const widths = [...(options.widths ?? [1600, 1024])];
  const height = options.height ?? 1000;
  const target = qcTarget(options.url, options.sheet);
  if (!target.ok) return { outcome: "error", dir: null, report: null, refusal: target };
  const { page, policy } = target;

  if (insideSourceTree(options.parent ?? tmpdir())) return { outcome: "error", dir: null, report: null, refusal: refuse("folder_not_private", "use an existing parent outside any source tree") };
  if (!widths.length || widths.length > 2 || new Set(widths).size !== widths.length || ![...widths, height].every(n => Number.isInteger(n) && n >= 320 && n <= 3840))
    return { outcome: "error", dir: null, report: null, refusal: refuse("bad_policy", "use one or two distinct viewport widths and dimensions from 320 to 3840") };
  let demo: Demo;
  try { demo = await verifyDemo(page); }
  catch { return { outcome: "error", dir: null, report: null, refusal: refuse("evidence_unknown", "no fresh disposable Showcase receipt for this sheet") }; }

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
      trace.record({ kind: "refusal", code: event.refusal.code, effect: event.refusal.effect, detail: event.refusal.detail });
    } else if (event.note) {
      trace.record({ kind: "note", detail: event.note });
    }
  };

  trace.record({ kind: "env", tool: "bim-computer-use qc", mode: policy.mode, policyDigest: policy.digest, pageUrl: page.href, sheet: options.sheet, widths: [...widths], platform: process.platform });

  let browserProduct = "none";
  let driver: BrowserDriver | null = null;
  let failed = false;
  try {
    const found = options.browser ? findBrowser({ MUTINY_CU_BROWSER: options.browser }) : findBrowser();
    const executable = found.state === "known" ? found.value : null;
    if (!executable) {
      notChecked.push({ what: "everything", why: "no local Chrome or Edge was found; set MUTINY_CU_BROWSER to one (the run never downloads a browser)" });
      failed = true;
    } else {
      const browser = await BrowserDriver.launch({ executable, allowedHosts: policy.allowedHosts, page: page.href, onEvent });
      driver = browser;
      browserProduct = browser.product;
      log(`browser: ${browserProduct}`);
      await browser.setViewport(widths[0] ?? 1600, height);
      await browser.setColorScheme("light");
      // The readiness baseline is read at navigation start (#3515). The fresh tab must still be on a page that is not
      // the editor, so "ready" is known to be false before the sheet opens. A page that was already there could
      // have shown "All changes saved" from an earlier load, which would prove nothing.
      const start = await browser.pageHost();
      const baseline: Evidence<boolean> = start.state === "absent" ? known(false) : unknown("a page was open before the sheet");
      await browser.navigate(page.href);

      let steps = 0;
      const sessionStart = startedAt.getTime();
      const allow = async (action: "read" | "look") => {
        if (refusals.length || trace.isStopped) throw new RefusedError(refuse("evidence_unknown", "an earlier refusal stopped capture"));
        const pageHost = await browser.pageHost(page.href);
        const decision = checkAction(policy, { steps, startedAt: sessionStart, now: Date.now() }, { action, pageHost });
        if (!decision.ok) throw new RefusedError(decision);
        steps++;
      };
      const readReady = async (scheme: "light" | "dark"): Promise<Evidence<boolean>> => {
        await allow("read");
        const result = readyState.safeParse(await browser.ready());
        if (!result.success) return unknown("the ready state could not be read");
        return known(result.data.saved && result.data.paper && result.data.idle &&
          result.data.scheme === scheme && result.data.open === "sheet:" + demo.sheetId);
      };
      const ready = async (scheme: "light" | "dark") => saidYes(await readReady(scheme));
      const timeout = Math.max(0, Math.min(Math.trunc(options.readyTimeoutMs ?? MAX_TIMEOUT_MS), MAX_TIMEOUT_MS));
      const settled = await waitFor(baseline, () => readReady("light"), {
        timeoutMs: timeout, intervalMs: Math.max(100, Math.ceil(timeout / 10)), remainingMs: policy.limits.maxMillis - (Date.now() - sessionStart),
      });
      trace.record({ kind: "wait", action: "wait", condition: "sheet ready", baseline: settled.baseline, outcome: settled.outcome,
        status: settled.status, met: settled.met, elapsedMs: settled.elapsedMs, polls: settled.polls });
      if (settled.outcome === "failed") throw new RefusedError(refuse("time_limit", "the requested sheet did not settle"));
      if (settled.outcome !== "verified") throw new RefusedError(refuse("evidence_unknown", settled.outcome === "already_true"
        ? "the sheet looked ready before it opened, which proves nothing" : "whether the sheet opened could not be read"));
      for (const scheme of SCHEMES) {
        await browser.setColorScheme(scheme);
        for (const width of widths) {
          await browser.setViewport(width, height);
          await allow("read");
          if (await browser.settle() !== true) throw new RefusedError(refuse("evidence_unknown", "the viewport did not settle"));
          const verify = async () => {
            await verifyDemo(page, demo);
            if (!await ready(scheme)) throw new RefusedError(refuse("evidence_unknown", "the requested sheet or colour scheme changed"));
          };
          await verify();
          await allow("look");
          const look = await browser.look(async () => { await verify(); await allow("read"); });
          await recordLook(browser, trace, look, scheme, width, captures, checks, notChecked, verify, allow);
          log(`look ${scheme} ${width}px: ${look.captureId}`);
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

  for (const scheme of SCHEMES) for (const width of widths) for (const part of ["viewport", "toolbar", "paper"]) {
    const capture = captures.find(c => c.scheme === scheme && c.width === width && c.part === part);
    const what = `${part} capture, ${scheme} at ${width} px`;
    if ((!capture?.file || !readBlob(trace.dir, capture.sha384, "png").ok) && !notChecked.some(item => item.what === what))
      notChecked.push({ what, why: "required image missing or unreadable" });
  }
  const incomplete = notChecked.length > 0 || checks.length !== widths.length * SCHEMES.length * 4;
  const outcome: QcReport["outcome"] = failed || refusals.length || trace.isStopped ? "error"
    : overallOutcome([...checks.map(check => check.status), ...(incomplete ? ["unknown" as const] : [])]);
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
    pageErrors: (driver?.errors ?? []).map((error) => ({ source: error.source, text: "details omitted" })),
    refusals,
  };
  try {
    const stopped = trace.record({ kind: "outcome", outcome, checks: checks.length, pageErrors: report.pageErrors.length });
    const written = stopped ?? trace.writeFile("report.json", `${JSON.stringify(report, null, 2)}\n`);
    if (written || !existsSync(path.join(trace.dir, "report.json"))) {
      report.outcome = "error";
      notChecked.push({ what: "report", why: written?.detail ?? "the report was not saved" });
    }
    trace.close(report.outcome);
  } catch {
    report.outcome = "error";
    notChecked.push({ what: "report", why: "the trace or report could not be saved" });
  }
  return { outcome: report.outcome, dir: trace.dir, report };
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
  verify: () => Promise<void>,
  allow: (action: "look" | "read") => Promise<void>,
): Promise<void> {
  // Keep images in memory until the whole frame is revalidated. Do not persist raw accessibility nodes.
  const images: Array<["viewport" | "toolbar" | "paper", Buffer]> = [["viewport", look.screenshot]];
  const results: CheckResult[] = [checkUnnamedControls(look.tree)];
  await verify();
  await allow("read");
  const snapshot = pageSnapshot.safeParse(await driver.snapshot());
  if (!snapshot.success) throw new RefusedError(refuse("evidence_unknown", "the editor snapshot is incomplete"));
  const data = snapshot.data;
  if (data.viewport.width !== width || !data.toolbarId) throw new RefusedError(refuse("evidence_unknown", "wrong viewport or ribbon"));
  results.push(checkControlContrast(data.controls, data.controlsCapped), checkColourSource(data.inline, data.styledCapped), checkPaper(data.paper));
  for (const [part, rect] of [["toolbar", data.toolbar], ["paper", data.paper.state === "known" ? data.paper.rect : null]] as const) {
    const clip = rect ? intersect(rect, data.viewport.width, data.viewport.height) : null;
    if (!clip) {
      notChecked.push({ what: `${part} capture, ${scheme} at ${width} px`, why: `no visible ${part} on the page` });
      continue;
    }
    await verify();
    await allow("look");
    images.push([part, await driver.screenshot(clip)]);
  }
  await verify();
  for (const [part, bytes] of images) {
    if (bytes.length <= 8 || !bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10])))
      throw new RefusedError(refuse("evidence_unknown", "the screenshot was not a PNG"));
    const stored = trace.putBlob(bytes, "png");
    if ("ok" in stored) {
      notChecked.push({ what: `${part} capture, ${scheme} at ${width} px`, why: stored.detail });
      throw new RefusedError(stored);
    }
    captures.push({ captureId: look.captureId, scheme, width, part, file: stored.file ?? null, sha384: stored.sha384, bytes: stored.bytes,
      ...(part === "toolbar" ? { toolbarId: "ribbon-commands" as const } : {}) });
  }
  trace.record({ kind: "look", action: "look", capture: look.captureId, scheme, width, navigations: look.frame.navigations,
    treeNodes: look.tree.nodes.length, complete: look.tree.complete, stopReason: look.tree.stopReason });
  for (const result of results) {
    checks.push({ id: result.id, scheme, width, status: result.status, summary: result.summary, findings: result.findings.map((finding) => ({ ...finding })), ...(result.notRead ? { notRead: result.notRead } : {}) });
    trace.record({ kind: "check", check: result.id, scheme, width, status: result.status, findingCount: result.findings.length });
  }
}
