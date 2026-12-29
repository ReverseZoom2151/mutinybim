/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Loads every fixture scenario in a real local Chrome or Edge with a fresh profile, looks, and reads the page's own
// counters from the fixture server (#3513). No driver actions yet: the counters prove a look sent nothing. It never
// downloads a browser; without one, or on CI unless MUTINY_CU_LIVE=1, it is skipped and its name says why.
// MUTINY_CU_FIXTURE_PORT picks the server port (default: any free one).

import { BrowserDriver, findBrowser, type AxTree } from "../src/cdp/browser";
import { FIXTURE_SCENARIOS } from "../src/fixture/scenarios";
import { startFixtureServer, type FixtureServer } from "../src/fixture/server";

const browser = findBrowser();
const skipReason =
  browser.state !== "known" ? (browser.state === "unknown" ? browser.reason : "no local Chrome or Edge was found; set MUTINY_CU_BROWSER")
  : process.env.CI && process.env.MUTINY_CU_LIVE !== "1" ? "on CI the live browser suite runs only with MUTINY_CU_LIVE=1"
  : null;

const live = skipReason ? describe.skip : describe;
if (skipReason) {
  describe("fixture page in a live browser", () => {
    it.skip(`skipped: ${skipReason}`, () => undefined);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const namesOf = (tree: AxTree, role: string) => tree.nodes
  .filter((node) => !node.ignored && node.role?.value === role)
  .map((node) => node.name?.value);

live("fixture page in a live browser (fresh profile, loopback only)", () => {
  let server: FixtureServer;
  let driver: BrowserDriver;
  beforeAll(async () => {
    if (browser.state !== "known") throw new Error("unreachable");
    server = await startFixtureServer({ port: Number(process.env.MUTINY_CU_FIXTURE_PORT ?? 0) });
    driver = await BrowserDriver.launch({ executable: browser.value, allowedHosts: [server.host], onEvent: () => undefined });
    await driver.setViewport(800, 600);
  }, 60_000);
  afterAll(async () => {
    await driver?.close();
    await server?.close();
  }, 30_000);

  async function openAndLook(id: string) {
    const { url, run } = server.open(id);
    await driver.navigate(url);
    for (let i = 0; i < 50 && server.counters(run).loaded === 0; i += 1) await sleep(100);
    return { run, look: await driver.look() };
  }

  it.each(FIXTURE_SCENARIOS.map((scenario) => scenario.id))("%s: loads once, and a look reaches no control", async (id) => {
    const { run, look } = await openAndLook(id);
    expect(look.tree.complete).toBe(true);
    await sleep(200);
    const counters = server.counters(run);
    expect(counters).toMatchObject({ loaded: 1, clicks: {}, raw: {}, untrusted: 0, inputs: {}, submits: {} });
  }, 60_000);

  it("stale-duplicated: after the look the page holds two Save buttons, and the counters show only the change", async () => {
    const { run, look } = await openAndLook("stale-duplicated");
    expect(namesOf(look.tree, "button")).toEqual(["Save"]);
    await server.advance(run);
    const again = await driver.look();
    expect(namesOf(again.tree, "button")).toEqual(["Save", "Save"]);
    expect(again.captureId).not.toBe(look.captureId);
    expect(server.counters(run)).toMatchObject({ loaded: 1, advanced: 1, clicks: {}, raw: {} });
  }, 60_000);

  it("stale-removed: after the look the target is gone", async () => {
    const { run, look } = await openAndLook("stale-removed");
    expect(namesOf(look.tree, "button")).toEqual(["Save"]);
    await server.advance(run);
    expect(namesOf((await driver.look()).tree, "button")).toEqual([]);
  }, 60_000);

  it("same-name: the look shows two controls with one name", async () => {
    const { look } = await openAndLook("same-name");
    expect(namesOf(look.tree, "button")).toEqual(["Delete", "Delete"]);
  }, 60_000);

  it("refused no request: every fixture request stayed on the allowed host", () => {
    expect(server.rejected).toBe(0);
  });
});
