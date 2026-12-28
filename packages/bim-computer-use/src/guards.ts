// SPDX-License-Identifier: Apache-2.0
//
// Browser driver guards (#3508), as pure functions so they can be tested without a browser: loopback hosts only, no
// credentials in URLs, no file:, javascript: or data: pages, every navigation and new window checked, a fixed hardened
// launch, and an exact list of the DevTools methods the driver may send.

import { refuse, type Refusal } from "./refusal";

export type Allowed<T> = { readonly ok: true } & T;

/** The three loopback spellings we accept. No other 127.x address, no LAN address, no name that only looks local. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export const isLoopbackHostname = (hostname: string): boolean => LOOPBACK_HOSTS.has(hostname.toLowerCase());

/**
 * An allowed host is written `host:port`, loopback only, for example `127.0.0.1:3197`. Returns a refusal for a host
 * that is not loopback, so a policy can never be built around a remote site.
 */
export function normalizeAllowedHost(entry: string): Allowed<{ host: string }> | Refusal {
  let url: URL;
  try {
    url = new URL(`http://${entry}`);
  } catch {
    return refuse("bad_url", "an allowed host must be written host:port");
  }
  if (url.username || url.password) return refuse("credentials_in_url", "an allowed host carries no user name or password");
  if (!isLoopbackHostname(url.hostname)) return refuse("host_not_loopback", "only loopback hosts can be allowed in this slice");
  if (url.pathname !== "/" || url.search || url.hash || !/:\d+$/.test(entry)) return refuse("bad_url", "an allowed host must be written host:port");
  return { ok: true, host: `${url.hostname.toLowerCase()}:${url.port || "80"}` };
}

/** A page URL the driver may open or stay on: http, loopback, no credentials, on the allowed list. */
export function checkPageUrl(raw: string, allowedHosts: readonly string[]): Allowed<{ url: URL }> | Refusal {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse("bad_url", "the address could not be read as a URL");
  }
  if (url.protocol !== "http:") return refuse("scheme_not_allowed", `the ${url.protocol} scheme is not allowed; only http on loopback`);
  if (url.username || url.password) return refuse("credentials_in_url", "a URL with a user name or password is refused");
  if (!isLoopbackHostname(url.hostname)) return refuse("host_not_loopback", "only loopback hosts are allowed");
  const port = url.port || "80";
  if (!allowedHosts.includes(`${url.hostname.toLowerCase()}:${port}`)) return refuse("host_not_allowed", "the host is not on this session's allowed list");
  return { ok: true, url };
}

export type NavigationDecision = Allowed<{ follow: true }> | Refusal;

/**
 * Checked when any navigation starts in the page: typed, a link, a redirect or a history move. `about:blank` is the
 * driver's own empty start page. A browser error page ends the step.
 */
export function checkNavigation(raw: string, allowedHosts: readonly string[]): NavigationDecision {
  if (raw === "about:blank") return { ok: true, follow: true };
  if (raw.startsWith("chrome-error:")) return refuse("navigation_error", "the browser showed an error page");
  const page = checkPageUrl(raw, allowedHosts);
  return page.ok ? { ok: true, follow: true } : page;
}

/**
 * A tab or popup the page opened. The driver keeps one page: an allowed address may load in the current page (from
 * slice 3), anything else is refused. In read-only mode the runner closes every new target either way.
 */
export function onNewTarget(raw: string, allowedHosts: readonly string[]): Allowed<{ loadInCurrentPage: string }> | Refusal {
  if (raw === "" || raw === "about:blank") return refuse("new_window_refused", "a new window was opened; the driver keeps one page");
  const page = checkPageUrl(raw, allowedHosts);
  return page.ok ? { ok: true, loadInCurrentPage: page.url.href } : page;
}

/** A download never lands on disk through the screen layer in slices 1 to 3. */
export const onDownload = (): Refusal => refuse("download_refused", "downloads are off; files come back through scripts and exports");

/** A certificate error ends the session; there is no option to ignore it. */
export const onCertificateError = (): Refusal => refuse("certificate_error", "the page's certificate was not trusted; the session ends");

/** The DevTools socket: `ws://` to loopback, the browser endpoint only, no credentials. */
export function checkDevToolsSocket(raw: string): Allowed<{ url: string }> | Refusal {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse("bad_url", "the DevTools address could not be read");
  }
  if (url.protocol !== "ws:") return refuse("scheme_not_allowed", "the DevTools socket must be ws:// on loopback");
  if (url.username || url.password) return refuse("credentials_in_url", "the DevTools address carries credentials");
  if (!isLoopbackHostname(url.hostname)) return refuse("host_not_loopback", "the DevTools socket must be on loopback");
  if (!/^\/devtools\/browser\/[A-Za-z0-9_-]+$/.test(url.pathname) || url.search || url.hash) return refuse("bad_url", "only the browser endpoint is accepted");
  return { ok: true, url: url.href };
}

/**
 * Reads the browser's `DevToolsActivePort` file (line 1 the port, line 2 the path) and builds the socket address
 * ourselves on 127.0.0.1. The file is outside data: anything unexpected is refused.
 */
export function devToolsSocketFromFile(contents: string): Allowed<{ url: string }> | Refusal {
  const [portLine = "", pathLine = ""] = contents.split(/\r?\n/);
  if (!/^\d{1,5}$/.test(portLine)) return refuse("bad_url", "DevToolsActivePort has no port on its first line");
  const port = Number(portLine);
  if (port < 1 || port > 65535) return refuse("bad_url", "DevToolsActivePort names a port out of range");
  return checkDevToolsSocket(`ws://127.0.0.1:${port}${pathLine}`);
}

/**
 * The fixed launch (#3508). A fresh profile is added by the launcher. The browser sandbox stays on: nothing here may
 * turn it off, and `launchArgs` checks that on every launch.
 */
export const LAUNCH_FLAGS: readonly string[] = [
  "--headless=new",
  "--remote-debugging-port=0",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-default-apps",
  "--disable-component-update",
  "--disable-extensions",
  "--disable-sync",
  "--disable-background-networking",
  "--disable-client-side-phishing-detection",
  "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication",
  "--deny-permission-prompts",
  "--mute-audio",
  "--hide-scrollbars",
  "--password-store=basic",
  "--use-mock-keychain",
];

/** Flags that weaken the browser or reach past the fresh profile. A launch holding any of them is refused. */
export const FORBIDDEN_FLAGS: readonly string[] = [
  "--no-sandbox",
  "--disable-setuid-sandbox",
  "--disable-gpu-sandbox",
  "--disable-seccomp-filter-sandbox",
  "--disable-namespace-sandbox",
  "--no-zygote",
  "--disable-web-security",
  "--ignore-certificate-errors",
  "--ignore-certificate-errors-spki-list",
  "--allow-running-insecure-content",
  "--allow-insecure-localhost",
  "--remote-debugging-address",
  "--remote-allow-origins",
  "--profile-directory",
  "--load-extension",
  "--enable-automation-extension",
];

const flagName = (flag: string) => flag.split("=")[0] ?? flag;

export function forbiddenFlagsIn(flags: readonly string[]): string[] {
  return flags.filter((flag) => FORBIDDEN_FLAGS.includes(flagName(flag)));
}

/** The full argument list for one launch, with the fresh profile directory the launcher just made. */
export function launchArgs(profileDir: string): Allowed<{ args: string[] }> | Refusal {
  const args = [...LAUNCH_FLAGS, `--user-data-dir=${profileDir}`, "about:blank"];
  const bad = forbiddenFlagsIn(args);
  if (bad.length) return refuse("launch_flag_forbidden", `the launch holds a forbidden flag (${bad.join(", ")})`);
  return { ok: true, args };
}

/**
 * The DevTools methods the runner's own code may send. Exact and case-sensitive. Nothing here types, clicks, reads
 * cookies, sets files or turns downloads on.
 */
export const RUNNER_METHODS: ReadonlySet<string> = new Set([
  "Accessibility.enable",
  "Accessibility.getFullAXTree",
  "Browser.close",
  "Browser.getVersion",
  "Browser.setDownloadBehavior",
  "Emulation.setDeviceMetricsOverride",
  "Emulation.setEmulatedMedia",
  "Fetch.continueRequest",
  "Fetch.enable",
  "Fetch.failRequest",
  "Log.enable",
  "Page.captureScreenshot",
  "Page.createIsolatedWorld",
  "Page.enable",
  "Page.getFrameTree",
  "Page.handleJavaScriptDialog",
  "Page.navigate",
  "Runtime.enable",
  "Runtime.evaluate",
  "Target.attachToTarget",
  "Target.closeTarget",
  "Target.createTarget",
  "Target.setDiscoverTargets",
]);

/** What a model may send. Empty in slice 1: there is no agent mode yet, and there will never be raw `eval` or CDP. */
export const AGENT_METHODS: ReadonlySet<string> = new Set();

export function checkMethod(allowed: ReadonlySet<string>, method: string): Allowed<{ method: string }> | Refusal {
  return allowed.has(method) ? { ok: true, method } : refuse("method_not_allowed", `the DevTools method ${method || "(empty)"} is not on the list`);
}
