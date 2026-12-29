// SPDX-License-Identifier: Apache-2.0
//
// The browser driver (#3449, #3508). It launches a local Chrome or Edge with a fresh empty profile and the fixed
// hardened flags, connects over loopback, and keeps exactly one page. Every navigation (typed, link, redirect, frame)
// is checked against the allowed hosts before it starts; new windows are closed; downloads and dialogs are refused.
// It never attaches to a running browser or a signed-in profile: there is no option for either.

import { type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { CaptureRegistry, type CaptureFrame, type CaptureId } from "../capture";
import { absent, known, unknown, type Evidence, type StopReason } from "../evidence";
import { checkNavigation, checkPageUrl, devToolsSocketFromFile, launchArgs, onDownload, onNewTarget, RUNNER_METHODS } from "../guards";
import { spawnHelper } from "../helper";
import { refuse, RefusedError, type Refusal } from "../refusal";
import { sha384 } from "../trace";
import { READY_SCRIPT, SETTLE_SCRIPT, SNAPSHOT_SCRIPT } from "../qc/page-scripts";
import { CdpClient, type CdpEvent } from "./client";

/** Where a local Chrome or Edge is, if any. `MUTINY_CU_BROWSER` overrides, but must still name a Chromium browser. */
export function findBrowser(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform, exists: (file: string) => boolean = existsSync): Evidence<string> {
  const override = env.MUTINY_CU_BROWSER;
  if (override) {
    const base = path.basename(override);
    if (!/^(chrome|msedge|chromium|chromium-browser|google-chrome(-stable)?|microsoft-edge(-stable)?|Google Chrome|Microsoft Edge|Chromium)(\.exe)?$/i.test(base)) {
      return unknown("MUTINY_CU_BROWSER does not name Chrome, Edge or Chromium");
    }
    return exists(override) ? known(override) : unknown("MUTINY_CU_BROWSER names a file that does not exist");
  }
  const candidates: string[] = [];
  if (platform === "win32") {
    for (const root of [env["ProgramFiles(x86)"], env.ProgramFiles, env.LOCALAPPDATA]) {
      if (!root) continue;
      candidates.push(path.win32.join(root, "Microsoft", "Edge", "Application", "msedge.exe"));
      candidates.push(path.win32.join(root, "Google", "Chrome", "Application", "chrome.exe"));
    }
  } else if (platform === "darwin") {
    candidates.push("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "/Applications/Chromium.app/Contents/MacOS/Chromium");
  } else {
    candidates.push("/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge", "/usr/bin/microsoft-edge-stable");
  }
  const found = candidates.find((file) => exists(file));
  return found ? known(found) : absent();
}

export interface AxNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  childIds?: string[];
  [field: string]: unknown;
}
const axNode: z.ZodType<AxNode> = z.looseObject({
  nodeId: z.string(),
  ignored: z.boolean().optional(),
  role: z.looseObject({ value: z.unknown().optional() }).optional(),
  name: z.looseObject({ value: z.unknown().optional() }).optional(),
  childIds: z.array(z.string()).optional(),
});
const axTreeReply = z.looseObject({ nodes: z.array(z.unknown()) });

export interface AxTree {
  readonly nodes: readonly AxNode[];
  readonly complete: boolean;
  readonly stopReason: StopReason;
  /** Nodes the browser reported, when known; more than `nodes.length` after a cut. */
  readonly total: number | null;
}

export interface Observation {
  readonly captureId: CaptureId;
  readonly frame: CaptureFrame;
  readonly screenshot: Buffer;
  readonly screenshotSha384: string;
  readonly tree: AxTree;
}

export interface PageError {
  readonly source: "exception" | "console" | "log";
  readonly text: string;
}

export interface DriverEvent {
  readonly kind: "refusal" | "note";
  readonly refusal?: Refusal;
  readonly note?: string;
  readonly url?: string;
}

export interface LaunchOptions {
  readonly executable: string;
  readonly allowedHosts: readonly string[];
  /** Called for every refusal and note, so the runner can trace it. */
  readonly onEvent: (event: DriverEvent) => void;
  readonly page?: string;
  readonly timeoutMs?: number;
  readonly maxAxNodes?: number;
}

const targetInfo = z.looseObject({ targetId: z.string(), type: z.string(), url: z.string() });
const targetCreated = z.looseObject({ targetInfo });
const createTargetReply = z.looseObject({ targetId: z.string() });
const attachReply = z.looseObject({ sessionId: z.string() });
const versionReply = z.looseObject({ product: z.string() });
const frameTreeReply = z.looseObject({ frameTree: z.looseObject({ frame: z.looseObject({ id: z.string(), url: z.string() }) }) });
const isolatedWorldReply = z.looseObject({ executionContextId: z.number() });
const evaluateReply = z.looseObject({
  result: z.looseObject({ value: z.unknown().optional() }),
  exceptionDetails: z.unknown().optional(),
});
const screenshotReply = z.looseObject({ data: z.string() });
const navigateReply = z.looseObject({ errorText: z.string().optional() });
const pausedRequest = z.looseObject({ requestId: z.string(), request: z.looseObject({ url: z.string() }) });
const frameNavigated = z.looseObject({ frame: z.looseObject({ url: z.string(), parentId: z.string().optional() }) });

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForFile(file: string, deadline: number): Promise<string | null> {
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const text = readFileSync(file, "utf8");
      if (text.includes("\n")) return text;
    }
    await sleep(100);
  }
  return null;
}

export class BrowserDriver {
  private navigations = 0;
  private url = "about:blank";
  private viewport = { width: 1600, height: 1000, scale: 1 };
  private readonly captures = new CaptureRegistry();
  readonly errors: PageError[] = [];

  private constructor(
    private readonly child: ChildProcess,
    private readonly profileDir: string,
    private readonly client: CdpClient,
    private readonly targetId: string,
    private readonly sessionId: string,
    readonly product: string,
    private readonly options: LaunchOptions,
  ) {}

  /** Launches a fresh browser. Throws `RefusedError` on a guard refusal, `Error` when the browser does not start. */
  static async launch(options: LaunchOptions): Promise<BrowserDriver> {
    const timeout = options.timeoutMs ?? 20_000;
    const profileDir = mkdtempSync(path.join(tmpdir(), "mutiny-cu-profile-"));
    const args = launchArgs(profileDir);
    if (!args.ok) {
      rmSync(profileDir, { recursive: true, force: true });
      throw new RefusedError(args);
    }
    // Started through the one helper path (#3510): an allow-listed environment with no keys, no shell, telemetry off.
    let child: ChildProcess;
    let passed: readonly string[];
    try {
      const started = await spawnHelper({ name: "browser", version: "system", executable: options.executable, binary: { kind: "system-browser" }, args: args.args, cwd: profileDir });
      child = started.child;
      passed = started.trace.passed;
    } catch (error) {
      await removeProfile(profileDir);
      throw error;
    }
    let client: CdpClient | null = null;
    try {
      const portFile = await waitForFile(path.join(profileDir, "DevToolsActivePort"), Date.now() + timeout);
      if (portFile === null) throw new Error("the browser did not open its DevTools port in time");
      const socket = devToolsSocketFromFile(portFile);
      if (!socket.ok) throw new RefusedError(socket);
      client = await CdpClient.connect(socket.url, RUNNER_METHODS, timeout);
      const { product } = await client.call(versionReply, "Browser.getVersion");
      options.onEvent({ kind: "note", note: `started the system browser ${product} with only these variables: ${passed.join(", ")}` });
      await client.send("Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true });
      const { targetId } = await client.call(createTargetReply, "Target.createTarget", { url: "about:blank" });
      const { sessionId } = await client.call(attachReply, "Target.attachToTarget", { targetId, flatten: true });
      const driver = new BrowserDriver(child, profileDir, client, targetId, sessionId, product, options);
      await driver.start();
      return driver;
    } catch (error) {
      client?.close();
      child.kill();
      await removeProfile(profileDir);
      throw error;
    }
  }

  private async start(): Promise<void> {
    const { client, sessionId } = this;
    let discovering = true;
    client.on("event", (event: CdpEvent) => {
      void this.onEvent(event, discovering).catch(() => this.options.onEvent({ kind: "note", note: "a browser event could not be handled" }));
    });
    // Targets that already exist (the launch tab) arrive while discovery starts; they are closed quietly.
    await client.send("Target.setDiscoverTargets", { discover: true });
    discovering = false;
    await client.send("Page.enable", {}, sessionId);
    await client.send("Runtime.enable", {}, sessionId);
    await client.send("Log.enable", {}, sessionId);
    await client.send("Accessibility.enable", {}, sessionId);
    await client.send("Fetch.enable", { patterns: [{ urlPattern: "*", requestStage: "Request" }] }, sessionId);
  }

  private async onEvent(event: CdpEvent, discovering: boolean): Promise<void> {
    const { client, sessionId, options } = this;
    switch (event.method) {
      case "Target.targetCreated": {
        const parsed = targetCreated.safeParse(event.params);
        if (!parsed.success || parsed.data.targetInfo.type !== "page" || parsed.data.targetInfo.targetId === this.targetId) return;
        await client.send("Target.closeTarget", { targetId: parsed.data.targetInfo.targetId }).catch(() => undefined);
        if (discovering) {
          options.onEvent({ kind: "note", note: "closed the launch tab; the driver keeps one page" });
          return;
        }
        const decision = onNewTarget(parsed.data.targetInfo.url, options.allowedHosts);
        // Read-only mode never follows a new window, even to an allowed host.
        options.onEvent({ kind: "refusal", refusal: decision.ok ? refuse("new_window_refused", "a new window was opened and closed; read-only mode does not follow it") : decision, url: parsed.data.targetInfo.url });
        return;
      }
      case "Fetch.requestPaused": {
        if (event.sessionId !== sessionId) return;
        const parsed = pausedRequest.safeParse(event.params);
        if (!parsed.success) return;
        const url = parsed.data.request.url;
        const document = event.params.resourceType === "Document";
        const decision = options.page && document && options.page !== url
          ? refuse("navigation_error", "only the requested sheet document can load")
          : checkNavigation(url, options.allowedHosts);
        if (decision.ok) {
          await client.send("Fetch.continueRequest", { requestId: parsed.data.requestId }, sessionId);
        } else {
          await client.send("Fetch.failRequest", { requestId: parsed.data.requestId, errorReason: "BlockedByClient" }, sessionId);
          options.onEvent({ kind: "refusal", refusal: decision, url: parsed.data.request.url });
        }
        return;
      }
      case "Page.javascriptDialogOpening":
        if (event.sessionId !== sessionId) return;
        await client.send("Page.handleJavaScriptDialog", { accept: false }, sessionId);
        options.onEvent({ kind: "refusal", refusal: refuse("dialog_refused", "the page opened a dialog; it was dismissed") });
        return;
      case "Browser.downloadWillBegin":
        options.onEvent({ kind: "refusal", refusal: onDownload() });
        return;
      case "Page.frameNavigated": {
        if (event.sessionId !== sessionId) return;
        const parsed = frameNavigated.safeParse(event.params);
        if (!parsed.success || parsed.data.frame.parentId) return;
        this.navigations += 1;
        this.url = parsed.data.frame.url;
        if (this.url.startsWith("chrome-error:")) options.onEvent({ kind: "refusal", refusal: refuse("navigation_error", "the browser showed an error page") });
        return;
      }
      case "Runtime.exceptionThrown":
      case "Runtime.consoleAPICalled":
      case "Log.entryAdded":
        if (event.sessionId === sessionId) this.recordError(event);
        return;
      default:
        return;
    }
  }

  private recordError(event: CdpEvent): void {
    if (this.errors.length >= 200) return;
    const p = event.params;
    if (event.method === "Runtime.exceptionThrown") {
      const details = z.looseObject({ exceptionDetails: z.looseObject({ text: z.string().optional(), exception: z.looseObject({ description: z.string().optional() }).optional() }) }).safeParse(p);
      const text = details.success ? (details.data.exceptionDetails.exception?.description ?? details.data.exceptionDetails.text ?? "") : "";
      this.errors.push({ source: "exception", text: text.slice(0, 500) });
    } else if (event.method === "Runtime.consoleAPICalled") {
      const call = z.looseObject({ type: z.string(), args: z.array(z.looseObject({ value: z.unknown().optional(), description: z.string().optional() })).optional() }).safeParse(p);
      if (!call.success || call.data.type !== "error") return;
      const text = (call.data.args ?? []).map((arg) => (typeof arg.value === "string" ? arg.value : arg.description ?? "")).join(" ");
      this.errors.push({ source: "console", text: text.slice(0, 500) });
    } else {
      const entry = z.looseObject({ entry: z.looseObject({ level: z.string(), text: z.string().optional() }) }).safeParse(p);
      if (!entry.success || entry.data.entry.level !== "error") return;
      this.errors.push({ source: "log", text: (entry.data.entry.text ?? "").slice(0, 500) });
    }
  }

  /** Opens an allowed page and waits for its load event. */
  async navigate(raw: string, timeoutMs = 60_000): Promise<void> {
    const page = checkPageUrl(raw, this.options.allowedHosts);
    if (!page.ok) throw new RefusedError(page);
    let stopWaiting = () => undefined as void;
    const loaded = new Promise<void>((resolve, reject) => {
      const onLoad = (event: CdpEvent) => {
        if (event.method !== "Page.loadEventFired" || event.sessionId !== this.sessionId) return;
        stopWaiting();
        resolve();
      };
      const timer = setTimeout(() => {
        stopWaiting();
        reject(new Error("the page did not finish loading in time"));
      }, timeoutMs);
      stopWaiting = () => {
        clearTimeout(timer);
        this.client.off("event", onLoad);
      };
      this.client.on("event", onLoad);
    });
    try {
      const reply = await this.client.call(navigateReply, "Page.navigate", { url: page.url.href }, this.sessionId);
      if (reply.errorText) throw new RefusedError(refuse("navigation_error", "the browser could not open the page"));
    } catch (error) {
      stopWaiting();
      loaded.catch(() => undefined);
      throw error;
    }
    await loaded;
  }

  async setColorScheme(scheme: "light" | "dark"): Promise<void> {
    await this.client.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: scheme }] }, this.sessionId);
  }

  async setViewport(width: number, height: number): Promise<void> {
    await this.client.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false }, this.sessionId);
    this.viewport = { width, height, scale: 1 };
  }

  /**
   * Runs one of the package's own read-only scripts in a private isolated world, so page script can neither see nor
   * change it. Fixed options: value returned by copy, no user gesture, no console helpers.
   */
  async ready(): Promise<unknown> { return this.#evaluateIsolated(READY_SCRIPT, 5_000); }
  async settle(): Promise<unknown> { return this.#evaluateIsolated(SETTLE_SCRIPT); }
  async snapshot(): Promise<unknown> { return this.#evaluateIsolated(SNAPSHOT_SCRIPT, 20_000); }

  async #evaluateIsolated(expression: string, timeoutMs = 15_000): Promise<unknown> {
    const { frameTree } = await this.client.call(frameTreeReply, "Page.getFrameTree", {}, this.sessionId);
    const { executionContextId } = await this.client.call(isolatedWorldReply, "Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "mutiny-computer-use", grantUniveralAccess: false }, this.sessionId);
    const reply = await this.client.call(evaluateReply, "Runtime.evaluate", {
      expression, contextId: executionContextId, returnByValue: true, awaitPromise: true, userGesture: false, includeCommandLineAPI: false, timeout: timeoutMs,
    }, this.sessionId, timeoutMs + 5_000);
    if (reply.exceptionDetails !== undefined) throw new Error("the read-only page script failed");
    return reply.result.value;
  }

  /**
   * The page's `host:port`, read where page script cannot fake it: the origin from an isolated world must match the
   * main frame URL the browser reports. Anything else is `unknown`.
   */
  async pageHost(expected?: string): Promise<Evidence<string>> {
    try {
      const { frameTree } = await this.client.call(frameTreeReply, "Page.getFrameTree", {}, this.sessionId);
      const origin = await this.#evaluateIsolated("window.origin", 5_000);
      if (typeof origin !== "string") return unknown("the page origin was not text");
      const frameUrl = new URL(frameTree.frame.url);
      if (expected !== undefined && (frameUrl.href !== expected || this.navigations !== 1)) return unknown("the requested editor page changed");
      if (frameUrl.origin !== origin) return unknown("the page origin and the frame URL disagree");
      if (frameUrl.protocol !== "http:") return absent();
      return known(`${frameUrl.hostname.toLowerCase()}:${frameUrl.port || "80"}`);
    } catch {
      return unknown("the page origin could not be read");
    }
  }

  private async readAxTree(): Promise<AxTree> {
    const max = this.options.maxAxNodes ?? 20_000;
    let reply: unknown;
    try {
      reply = await this.client.call(axTreeReply, "Accessibility.getFullAXTree", {}, this.sessionId, 20_000);
    } catch (error) {
      const timedOut = error instanceof Error && /timed out/.test(error.message);
      return { nodes: [], complete: false, stopReason: timedOut ? "timeout" : "read_error", total: null };
    }
    const raw = axTreeReply.parse(reply).nodes;
    const nodes: AxNode[] = [];
    let unreadable = 0;
    for (const item of raw.slice(0, max)) {
      const node = axNode.safeParse(item);
      if (node.success) nodes.push(node.data);
      else unreadable += 1;
    }
    if (raw.length > max) return { nodes, complete: false, stopReason: "node_limit", total: raw.length };
    if (unreadable > 0) return { nodes, complete: false, stopReason: "read_error", total: raw.length };
    return { nodes, complete: true, stopReason: "complete", total: raw.length };
  }

  /** A screenshot (whole viewport or a clip in CSS pixels). */
  async screenshot(clip?: { x: number; y: number; width: number; height: number }): Promise<Buffer> {
    const { data } = await this.client.call(screenshotReply, "Page.captureScreenshot", {
      format: "png", captureBeyondViewport: false, fromSurface: true, ...(clip ? { clip: { ...clip, scale: 1 } } : {}),
    }, this.sessionId, 30_000);
    return Buffer.from(data, "base64");
  }

  /** One look: a screenshot, the accessibility tree and a fresh one-use capture id bound to this frame. */
  async look(beforeTree?: () => Promise<void>): Promise<Observation> {
    const screenshot = await this.screenshot();
    await beforeTree?.();
    const tree = await this.readAxTree();
    const frame: CaptureFrame = { url: this.url, navigations: this.navigations, viewport: { ...this.viewport } };
    const digest = sha384(screenshot);
    return { captureId: this.captures.mint(frame, digest), frame, screenshot, screenshotSha384: digest, tree };
  }

  async close(): Promise<void> {
    await this.client.send("Browser.close", {}, undefined, 5_000).catch(() => undefined);
    this.client.close();
    if (this.child.exitCode === null) {
      await Promise.race([new Promise((resolve) => this.child.once("exit", resolve)), sleep(5_000)]);
      if (this.child.exitCode === null) this.child.kill();
    }
    await removeProfile(this.profileDir);
  }
}

/** The browser's last helpers may still hold files for a moment after exit. */
async function removeProfile(dir: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await sleep(100);
    }
  }
}
