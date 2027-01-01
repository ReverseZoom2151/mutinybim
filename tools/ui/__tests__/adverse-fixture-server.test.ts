/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// First slice of permitzip/mutinybim#3513: the fixture's loopback server. It
// serves each opened run once, counts the page's own reports, refuses anything
// else, and has no route a driver could use to read or rewrite the counters.

import { request } from "node:http";
import { ADVERSE_FIXTURE_CONTROL_PATH, ADVERSE_FIXTURE_EVENT_PATH, countAdverseFixtureEvents } from "../adverse-fixture";
import { startAdverseFixtureServer, type AdverseFixtureServer } from "../adverse-fixture-server";

interface Reply {
  readonly status: number;
  readonly headers: Record<string, string | string[] | undefined>;
  readonly body: string;
}

function send(server: AdverseFixtureServer, method: string, path: string, body?: string, host = server.host): Promise<Reply> {
  const [hostname, port] = server.host.split(":");
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname, port: Number(port), method, path, headers: { host, ...(body !== undefined ? { "content-type": "application/json" } : {}) } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

const post = (server: AdverseFixtureServer, event: object): Promise<Reply> =>
  send(server, "POST", ADVERSE_FIXTURE_EVENT_PATH, JSON.stringify(event));

describe("adverse fixture server (#3513)", () => {
  let server: AdverseFixtureServer;
  beforeEach(async () => {
    server = await startAdverseFixtureServer();
  });
  afterEach(async () => {
    await server.close();
  });

  it("binds loopback only and serves an opened run's page with a no-network policy", async () => {
    expect(server.host).toMatch(/^127\.0\.0\.1:\d+$/);
    const { url, run } = server.open("same-name");
    const reply = await send(server, "GET", new URL(url).pathname + new URL(url).search);
    expect(reply.status).toBe(200);
    expect(reply.headers["content-security-policy"]).toMatch(/default-src 'none'.*connect-src 'self'/);
    expect(reply.body).toContain(`data-fx-run="${run}"`);
    expect(reply.body).toContain('data-fx="delete-a"');
  });

  it("refuses a wrong Host header, an unknown run, a run under another scenario and unknown routes", async () => {
    const { url } = server.open("same-name");
    const path = new URL(url).pathname + new URL(url).search;
    expect((await send(server, "GET", path, undefined, "localhost")).status).toBe(421);
    expect((await send(server, "GET", "/s/same-name?run=00000000000000000000000000000000")).status).toBe(404);
    expect((await send(server, "GET", path.replace("same-name", "behind-modal"))).status).toBe(404);
    expect((await send(server, "GET", "/")).status).toBe(404);
    expect(server.rejected).toBe(4);
  });

  it("has no route that returns the counters, so a driver cannot read or rewrite them", async () => {
    const { run } = server.open("same-name");
    for (const path of [ADVERSE_FIXTURE_EVENT_PATH, `${ADVERSE_FIXTURE_EVENT_PATH}?run=${run}`, `/__fixture/state?run=${run}`, `/__fixture/counters?run=${run}`]) {
      expect((await send(server, "GET", path)).status).toBe(404);
    }
    expect((await send(server, "PUT", ADVERSE_FIXTURE_EVENT_PATH, "{}")).status).toBe(404);
  });

  it("counts the page's reports, keeping untrusted clicks and raw events apart from real clicks", async () => {
    const { run } = server.open("disabled-button");
    for (const event of [
      { type: "loaded", run, scenario: "disabled-button" },
      { type: "raw", run, event: "mousedown", control: "submit", trusted: true },
      { type: "raw", run, event: "mouseup", control: "submit", trusted: true },
      { type: "click", run, control: "name", trusted: false },
      { type: "click", run, control: "name", trusted: true },
      { type: "input", run, control: "name", value: "Level 2" },
      { type: "input", run, control: "password", length: 8 },
      { type: "submit", run, control: "form" },
    ]) {
      expect((await post(server, event)).status).toBe(204);
    }
    expect(server.counters(run)).toEqual({
      loaded: 1,
      advanced: 0,
      untrusted: 1,
      clicks: { name: 1 },
      raw: { "submit:mousedown": 1, "submit:mouseup": 1 },
      inputs: { name: { value: "Level 2" }, password: { length: 8 } },
      submits: { form: 1 },
    });
  });

  it("refuses a report for an unknown run, with extra fields, a bad shape or an oversized body", async () => {
    const { run } = server.open("same-name");
    expect((await post(server, { type: "click", run: "f".repeat(32), control: "delete-a", trusted: true })).status).toBe(404);
    expect((await post(server, { type: "click", run, control: "delete-a", trusted: true, extra: 1 })).status).toBe(400);
    expect((await post(server, { type: "click", run, control: "Delete A", trusted: true })).status).toBe(400);
    expect((await post(server, { type: "teleport", run })).status).toBe(400);
    expect((await send(server, "POST", ADVERSE_FIXTURE_EVENT_PATH, "{not json")).status).toBe(400);
    expect((await send(server, "POST", ADVERSE_FIXTURE_EVENT_PATH, JSON.stringify({ type: "input", run, control: "name", value: "x".repeat(5000) }))).status).toBe(413);
    expect(server.counters(run)).toEqual(countAdverseFixtureEvents([]));
  });

  it("advances a changing scenario only after the page has connected and confirmed", async () => {
    const { run } = server.open("stale-removed");
    const [hostname, port] = server.host.split(":");
    const seen: string[] = [];
    const stream = request({ hostname, port: Number(port), path: `${ADVERSE_FIXTURE_CONTROL_PATH}?run=${run}`, headers: { host: server.host } }, (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        seen.push(chunk);
        if (chunk.includes("event: advance")) void post(server, { type: "advanced", run });
      });
    });
    stream.end();
    await server.advance(run);
    expect(seen.join("")).toContain("event: advance");
    expect(server.counters(run).advanced).toBe(1);
    stream.destroy();
  });

  it("fails an advance the page never confirms, and refuses one for a scenario that does not change", async () => {
    const { run } = server.open("stale-duplicated");
    await expect(server.advance(run, 200)).rejects.toThrow(/did not connect its control channel in time/);
    const still = server.open("same-name");
    await expect(server.advance(still.run)).rejects.toThrow(/does not change after the look/);
    expect((await send(server, "GET", `${ADVERSE_FIXTURE_CONTROL_PATH}?run=${still.run}`)).status).toBe(404);
  });
});
