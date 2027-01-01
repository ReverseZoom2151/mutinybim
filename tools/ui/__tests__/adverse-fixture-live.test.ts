/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// First slice of permitzip/mutinybim#3513: loads every fixture scenario in a
// disposable headless Chrome (fresh profile, loopback only) through main's
// read-only CDP helpers, looks, and reads the page's own counters from the
// fixture server. No actions: the counters prove a look and main's read-only
// reachability check sent nothing. For each scenario whose answer is a
// reachability refusal, main's `checkElementReachabilityViaCdp` must give that
// code on the live page. Skipped when no local Chrome is found, like the other
// live CDP suites here; it never downloads a browser.

import {
  checkElementReachabilityViaCdp,
  discoverChromeBinary,
  launchHeadlessChromeCdp,
  type HeadlessChromeCdpHandle,
} from "../click-reachability-cdp";
import { ADVERSE_FIXTURE_SCENARIOS } from "../adverse-fixture";
import { startAdverseFixtureServer, type AdverseFixtureServer } from "../adverse-fixture-server";

const chromeBinary = discoverChromeBinary();
const describeChrome = chromeBinary ? describe : describe.skip;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

interface AxNodeLite {
  readonly ignored?: boolean;
  readonly role?: { readonly value?: string };
  readonly name?: { readonly value?: string };
}

describeChrome("adverse fixture page in a live headless Chrome (#3513)", () => {
  let server: AdverseFixtureServer;
  let chrome: HeadlessChromeCdpHandle;

  beforeAll(async () => {
    server = await startAdverseFixtureServer();
    chrome = await launchHeadlessChromeCdp({ chromePath: chromeBinary ?? undefined, viewportWidth: 800, viewportHeight: 600 });
  }, 45_000);

  afterAll(async () => {
    if (chrome) await chrome.close();
    if (server) await server.close();
  }, 20_000);

  async function open(id: string): Promise<string> {
    const { url, run } = server.open(id);
    await chrome.navigate(url, 100);
    for (let i = 0; i < 50 && server.counters(run).loaded === 0; i += 1) await sleep(100);
    return run;
  }

  async function buttonNames(): Promise<Array<string | undefined>> {
    const reply = await chrome.client.send<{ nodes?: AxNodeLite[] }>("Accessibility.getFullAXTree", {});
    return (reply.nodes ?? [])
      .filter((node) => !node.ignored && node.role?.value === "button")
      .map((node) => node.name?.value);
  }

  it.each(ADVERSE_FIXTURE_SCENARIOS.map((scenario) => scenario.id))(
    "%s: loads once, and a look reaches no control",
    async (id) => {
      const run = await open(id);
      await buttonNames();
      await sleep(200);
      expect(server.counters(run)).toMatchObject({ loaded: 1, clicks: {}, raw: {}, untrusted: 0, inputs: {}, submits: {} });
    },
    30_000,
  );

  it.each(
    ADVERSE_FIXTURE_SCENARIOS.filter((scenario) => scenario.expect.kind === "refused" && scenario.expect.check === "reachability"),
  )("$id: main's read-only reachability check gives the expected refusal, and sends nothing", async (scenario) => {
    const run = await open(scenario.id);
    const checked = await checkElementReachabilityViaCdp(chrome.client, `[data-fx="${scenario.target}"]`, { actionKind: scenario.action });
    expect(checked.allowed).toBe(false);
    expect(scenario.expect.kind === "refused" && checked.result.code).toBe(scenario.expect.kind === "refused" && scenario.expect.code);
    await sleep(200);
    expect(server.counters(run)).toMatchObject({ loaded: 1, clicks: {}, raw: {}, untrusted: 0 });
  }, 30_000);

  it("stale-duplicated: after the look the page holds two Save buttons, and the counters show only the change", async () => {
    const run = await open("stale-duplicated");
    expect(await buttonNames()).toEqual(["Save"]);
    await server.advance(run);
    expect(await buttonNames()).toEqual(["Save", "Save"]);
    expect(server.counters(run)).toMatchObject({ loaded: 1, advanced: 1, clicks: {}, raw: {} });
  }, 30_000);

  it("stale-removed: after the look the target is gone", async () => {
    const run = await open("stale-removed");
    expect(await buttonNames()).toEqual(["Save"]);
    await server.advance(run);
    expect(await buttonNames()).toEqual([]);
  }, 30_000);

  it("same-name: the look shows two controls with one name", async () => {
    await open("same-name");
    expect(await buttonNames()).toEqual(["Delete", "Delete"]);
  }, 30_000);

  it("refused no request: every fixture request stayed on the allowed host and route", () => {
    expect(server.rejected).toBe(0);
  });
});
