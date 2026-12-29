/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Drives a real local Chrome or Edge against a fixture page on loopback. It never downloads a browser: without one,
// or on CI unless MUTINY_CU_LIVE=1, the suite is skipped and its name says why.

import { createServer, type Server } from "node:http";
import { type AddressInfo } from "node:net";
import { BrowserDriver, findBrowser, type DriverEvent } from "../src/cdp/browser";
import { checkAction, createPolicy } from "../src/policy";
import { checkUnnamedControls } from "../src/qc/checks";
import { sha384 } from "../src/trace";

const browser = findBrowser();
const skipReason =
  browser.state !== "known" ? (browser.state === "unknown" ? browser.reason : "no local Chrome or Edge was found; set MUTINY_CU_BROWSER")
  : process.env.CI && process.env.MUTINY_CU_LIVE !== "1" ? "on CI the live browser suite runs only with MUTINY_CU_LIVE=1"
  : null;

const PAGE = `<!doctype html><html><head><title>fixture</title></head><body>
<button>Named</button><button aria-label="Also named"></button><a href="/next">Next</a>
<script>console.error("fixture console error");</script></body></html>`;

const live = skipReason ? describe.skip : describe;

if (skipReason) {
  describe("live browser", () => {
    it.skip(`skipped: ${skipReason}`, () => undefined);
  });
}

live("live browser (fresh profile, loopback only)", () => {
  let server: Server;
  let base = "";
  let host = "";
  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "http://127.0.0.1:1/elsewhere" });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html" });
      res.end(PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    host = `127.0.0.1:${port}`;
    base = `http://${host}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("looks at an allowed page, refuses a redirect off the list, and refuses a disallowed address", async () => {
    const events: DriverEvent[] = [];
    if (browser.state !== "known") throw new Error("unreachable");
    const driver = await BrowserDriver.launch({ executable: browser.value, allowedHosts: [host], onEvent: (event) => events.push(event) });
    try {
      // Started through the one helper path (#3510): the trace note names the variables passed, and no key is among them.
      const started = events.find((event) => event.note?.startsWith("started the system browser"));
      expect(started?.note).toMatch(/DO_NOT_TRACK/);
      expect(started?.note).not.toMatch(/API_KEY|TOKEN|USERPROFILE|HOME/);
      await driver.setViewport(800, 600);
      await driver.navigate(`${base}/`);
      const pageHost = await driver.pageHost();
      expect(pageHost).toEqual({ state: "known", value: host });

      const made = createPolicy({ mode: "read-only", allowedHosts: [host], limits: { maxSteps: 5, maxMillis: 60_000 } });
      if (!made.ok) throw new Error(made.code);
      expect(checkAction(made.policy, { steps: 0, startedAt: 0, now: 1 }, { action: "look", pageHost })).toEqual({ ok: true, action: "look" });
      expect(checkAction(made.policy, { steps: 0, startedAt: 0, now: 1 }, { action: "click", pageHost })).toMatchObject({ code: "mode_forbids_action" });

      const look = await driver.look();
      expect(look.captureId).toMatch(/^cap_/);
      expect(look.screenshot.subarray(1, 4).toString()).toBe("PNG");
      expect(look.screenshotSha384).toBe(sha384(look.screenshot));
      expect(look.screenshotSha384).toMatch(/^[0-9a-f]{96}$/);
      expect(look.tree.complete).toBe(true);
      expect(checkUnnamedControls(look.tree).status).toBe("pass");
      expect(driver.errors.map((error) => error.source)).toContain("console");

      await expect(driver.navigate("http://example.com/")).rejects.toMatchObject({ refusal: { code: "host_not_loopback" } });
      await driver.navigate(`${base}/redirect`).catch(() => undefined);
      expect(events.some((event) => event.refusal?.code === "host_not_allowed")).toBe(true);
      expect(driver.product).toMatch(/Chrome|Edg|Chromium/);
    } finally {
      await driver.close();
    }
  }, 90_000);
});
