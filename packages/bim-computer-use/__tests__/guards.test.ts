/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import {
  AGENT_METHODS, checkDevToolsSocket, checkMethod, checkNavigation, checkPageUrl, devToolsSocketFromFile, FORBIDDEN_FLAGS, forbiddenFlagsIn,
  LAUNCH_FLAGS, launchArgs, normalizeAllowedHost, onDownload, onNewTarget, RUNNER_METHODS,
} from "../src/guards";

const ALLOWED = ["127.0.0.1:3197"];
const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);

describe("page URLs: loopback http on the allowed list only", () => {
  it.each([
    ["http://127.0.0.1:3197/m/showcase-demo", "ok"],
    ["http://127.0.0.1:3197/m/showcase-demo?view=sheet&sheet=C-104", "ok"],
    ["http://127.0.0.1:4000/", "host_not_allowed"],
    ["http://localhost:3197/", "host_not_allowed"],
    ["https://127.0.0.1:3197/", "scheme_not_allowed"],
    ["http://192.168.1.10:3197/", "host_not_loopback"],
    ["http://10.0.0.1:3197/", "host_not_loopback"],
    ["http://127.0.0.2:3197/", "host_not_loopback"],
    ["http://127.0.0.1.evil.test:3197/", "host_not_loopback"],
    ["http://127.0.0.1@evil.test:3197/", "credentials_in_url"],
    ["http://user:pass@127.0.0.1:3197/", "credentials_in_url"],
    ["http://example.com/", "host_not_loopback"],
    ["file:///C:/Windows/win.ini", "scheme_not_allowed"],
    ["javascript:alert(1)", "scheme_not_allowed"],
    ["data:text/html,hi", "scheme_not_allowed"],
    ["not a url", "bad_url"],
  ])("%s -> %s", (url, expected) => {
    expect(code(checkPageUrl(url, ALLOWED))).toBe(expected);
  });

  it("refuses a non-loopback host on the allowed list itself", () => {
    expect(code(normalizeAllowedHost("example.com:80"))).toBe("host_not_loopback");
    expect(code(normalizeAllowedHost("192.168.0.2:3197"))).toBe("host_not_loopback");
    expect(code(normalizeAllowedHost("127.0.0.1"))).toBe("bad_url");
    expect(normalizeAllowedHost("LOCALHOST:3197")).toEqual({ ok: true, host: "localhost:3197" });
  });
});

describe("navigations, new windows and downloads (#3508)", () => {
  it("follows only allowed navigations, including redirects, and stops on an error page", () => {
    expect(code(checkNavigation("about:blank", ALLOWED))).toBe("ok");
    expect(code(checkNavigation("http://127.0.0.1:3197/m/a", ALLOWED))).toBe("ok");
    expect(code(checkNavigation("http://evil.test/redirected", ALLOWED))).toBe("host_not_loopback");
    expect(code(checkNavigation("http://127.0.0.1:9999/", ALLOWED))).toBe("host_not_allowed");
    expect(code(checkNavigation("file:///etc/passwd", ALLOWED))).toBe("scheme_not_allowed");
    expect(code(checkNavigation("javascript:void(0)", ALLOWED))).toBe("scheme_not_allowed");
    expect(code(checkNavigation("chrome-error://chromewebdata/", ALLOWED))).toBe("navigation_error");
  });

  it("closes popups: an allowed one may load in the current page later, anything else is refused", () => {
    expect(onNewTarget("http://127.0.0.1:3197/m/b", ALLOWED)).toEqual({ ok: true, loadInCurrentPage: "http://127.0.0.1:3197/m/b" });
    expect(code(onNewTarget("http://evil.test/", ALLOWED))).toBe("host_not_loopback");
    expect(code(onNewTarget("about:blank", ALLOWED))).toBe("new_window_refused");
    expect(code(onDownload())).toBe("download_refused");
  });
});

describe("the DevTools socket", () => {
  it.each([
    ["ws://127.0.0.1:9222/devtools/browser/abc-123", "ok"],
    ["ws://[::1]:9222/devtools/browser/abc", "ok"],
    ["wss://127.0.0.1:9222/devtools/browser/abc", "scheme_not_allowed"],
    ["ws://192.168.0.5:9222/devtools/browser/abc", "host_not_loopback"],
    ["ws://127.0.0.1.evil.test:9222/devtools/browser/abc", "host_not_loopback"],
    ["ws://u:p@127.0.0.1:9222/devtools/browser/abc", "credentials_in_url"],
    ["ws://127.0.0.1:9222/devtools/page/abc", "bad_url"],
    ["ws://127.0.0.1:9222/devtools/browser/abc?x=1", "bad_url"],
    ["ws://[fe80::1]:9222/devtools/browser/abc", "host_not_loopback"],
  ])("%s -> %s", (url, expected) => {
    expect(code(checkDevToolsSocket(url))).toBe(expected);
  });

  it("builds the address from DevToolsActivePort itself, on 127.0.0.1", () => {
    expect(devToolsSocketFromFile("53111\n/devtools/browser/0f1e-22\n")).toEqual({ ok: true, url: "ws://127.0.0.1:53111/devtools/browser/0f1e-22" });
    expect(code(devToolsSocketFromFile("abc\n/devtools/browser/x"))).toBe("bad_url");
    expect(code(devToolsSocketFromFile("70000\n/devtools/browser/x"))).toBe("bad_url");
    expect(code(devToolsSocketFromFile("9222\n@evil.test/devtools/browser/x"))).not.toBe("ok");
  });
});

describe("launch flags", () => {
  it("never holds a flag that turns the sandbox off or trusts a bad certificate", () => {
    expect(forbiddenFlagsIn(LAUNCH_FLAGS)).toEqual([]);
    expect(LAUNCH_FLAGS).toEqual(expect.arrayContaining(["--headless=new", "--remote-debugging-port=0", "--disable-extensions", "--disable-sync", "--disable-background-networking"]));
    expect(LAUNCH_FLAGS.some((flag) => flag.startsWith("--user-data-dir"))).toBe(false);
  });

  it("refuses a launch list holding a forbidden flag", () => {
    for (const flag of FORBIDDEN_FLAGS) expect(forbiddenFlagsIn([...LAUNCH_FLAGS, flag])).toEqual([flag]);
    expect(forbiddenFlagsIn(["--no-sandbox=1"])).toEqual(["--no-sandbox=1"]);
  });

  it("adds only the fresh profile and about:blank", () => {
    const args = launchArgs("/tmp/mutiny-cu-profile-x");
    expect(args.ok && args.args.slice(-2)).toEqual(["--user-data-dir=/tmp/mutiny-cu-profile-x", "about:blank"]);
  });
});

describe("DevTools method lists", () => {
  it("are exact and case-sensitive", () => {
    expect(code(checkMethod(RUNNER_METHODS, "Page.captureScreenshot"))).toBe("ok");
    for (const method of ["page.captureScreenshot", "Page.", "Page", "", "Input.dispatchMouseEvent", "Input.insertText", "Network.getCookies", "Storage.getCookies", "DOM.setFileInputFiles", "Page.addScriptToEvaluateOnNewDocument", "Debugger.enable"]) {
      expect(code(checkMethod(RUNNER_METHODS, method))).toBe("method_not_allowed");
    }
  });

  it("give the runner no input and the model nothing at all in slice 1", () => {
    expect([...RUNNER_METHODS].filter((method) => method.startsWith("Input.") || method.startsWith("Network.") || method.startsWith("Storage."))).toEqual([]);
    expect(AGENT_METHODS.size).toBe(0);
    expect(code(checkMethod(AGENT_METHODS, "Runtime.evaluate"))).toBe("method_not_allowed");
  });
});
