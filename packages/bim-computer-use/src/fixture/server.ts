// SPDX-License-Identifier: Apache-2.0
//
// A tiny loopback server for the fixture page (#3513). It serves one page per opened run and keeps the page's own
// reports in memory, where only the test can read them: there is no route that returns them, so a driver cannot read
// or rewrite the counters it is judged by. Binds 127.0.0.1 only, checks the Host header, caps every request body, and
// serves the page with a policy that allows no network access beyond its own origin.

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type AddressInfo } from "node:net";
import { z } from "zod";
import { CONTROL_PATH, EVENT_PATH, fixturePage } from "./page";
import { fixtureScenario, type FixtureScenario } from "./scenarios";

const MAX_BODY = 4096;
const MAX_EVENTS = 2000;
const controlName = z.string().regex(/^[a-z0-9-]{1,64}$/);
const runToken = z.string().regex(/^[0-9a-f]{32}$/);

export type FixtureEvent =
  | { readonly type: "loaded"; readonly run: string; readonly scenario: string }
  | { readonly type: "raw"; readonly run: string; readonly event: "mousedown" | "mouseup"; readonly control: string; readonly trusted: boolean }
  | { readonly type: "click"; readonly run: string; readonly control: string; readonly trusted: boolean }
  | { readonly type: "input"; readonly run: string; readonly control: string; readonly value?: string; readonly length?: number }
  | { readonly type: "submit"; readonly run: string; readonly control: string }
  | { readonly type: "advanced"; readonly run: string };

// The page is code we wrote, but its reports arrive over HTTP, so they are checked here, once.
const fixtureEvent: z.ZodType<FixtureEvent> = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("loaded"), run: runToken, scenario: controlName }),
  z.strictObject({ type: z.literal("raw"), run: runToken, event: z.enum(["mousedown", "mouseup"]), control: controlName, trusted: z.boolean() }),
  z.strictObject({ type: z.literal("click"), run: runToken, control: controlName, trusted: z.boolean() }),
  z.strictObject({ type: z.literal("input"), run: runToken, control: controlName, value: z.string().max(200).optional(), length: z.number().int().min(0).max(100_000).optional() }),
  z.strictObject({ type: z.literal("submit"), run: runToken, control: controlName }),
  z.strictObject({ type: z.literal("advanced"), run: runToken }),
]);

/** What reached the page in one run, counted from its own reports. Untrusted (synthetic) events are counted apart. */
export interface FixtureCounters {
  readonly loaded: number;
  readonly advanced: number;
  /** Real click activations per control, from trusted events only. */
  readonly clicks: Readonly<Record<string, number>>;
  /** `control:mousedown` / `control:mouseup` counts, trusted only. A raw event is not proof of a click. */
  readonly raw: Readonly<Record<string, number>>;
  /** Clicks and raw events the page saw with `isTrusted` false. */
  readonly untrusted: number;
  /** Last value per ordinary input; secret fields report a length only. */
  readonly inputs: Readonly<Record<string, { readonly value?: string; readonly length?: number }>>;
  readonly submits: Readonly<Record<string, number>>;
}

interface Run {
  readonly scenario: FixtureScenario;
  readonly events: FixtureEvent[];
  readonly streams: Set<ServerResponse>;
  readonly waiters: Set<() => void>;
}

export interface FixtureServer {
  /** `127.0.0.1:<port>`, for the driver's allowed hosts. */
  readonly host: string;
  /** Opens a new run of a scenario and returns its page URL and run token. */
  open(scenarioId: string): { readonly url: string; readonly run: string };
  /** The page's own counters for a run. */
  counters(run: string): FixtureCounters;
  /** Every accepted report for a run, in order. */
  events(run: string): readonly FixtureEvent[];
  /** Requests refused: wrong Host, unknown run, bad or oversized body, unknown route. */
  readonly rejected: number;
  /** Tells the page to make its after-the-look change, and waits until the page says it did. */
  advance(run: string, timeoutMs?: number): Promise<void>;
  close(): Promise<void>;
}

const add = (map: Record<string, number>, key: string) => { map[key] = (map[key] ?? 0) + 1; };

export function countEvents(events: readonly FixtureEvent[]): FixtureCounters {
  const clicks: Record<string, number> = {};
  const raw: Record<string, number> = {};
  const inputs: Record<string, { value?: string; length?: number }> = {};
  const submits: Record<string, number> = {};
  let loaded = 0;
  let advanced = 0;
  let untrusted = 0;
  for (const event of events) {
    switch (event.type) {
      case "loaded": loaded += 1; break;
      case "advanced": advanced += 1; break;
      case "click": if (event.trusted) add(clicks, event.control); else untrusted += 1; break;
      case "raw": if (event.trusted) add(raw, `${event.control}:${event.event}`); else untrusted += 1; break;
      case "input": inputs[event.control] = event.value !== undefined ? { value: event.value } : { length: event.length ?? 0 }; break;
      case "submit": add(submits, event.control); break;
    }
  }
  return { loaded, advanced, clicks, raw, untrusted, inputs, submits };
}

const CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

/** Starts the server on 127.0.0.1. Port 0 picks a free one. */
export async function startFixtureServer(options: { port?: number } = {}): Promise<FixtureServer> {
  const runs = new Map<string, Run>();
  let rejected = 0;
  let host = "";

  const refuse = (res: ServerResponse, status: number) => {
    rejected += 1;
    res.writeHead(status, { "content-type": "text/plain", "cache-control": "no-store" });
    res.end();
  };

  const readBody = (req: IncomingMessage) => new Promise<string | null>((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    // An oversized body is read to the end and dropped, so the client gets the 413 rather than a reset.
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on("end", () => resolve(size > MAX_BODY ? null : Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(null));
  });

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.host !== host) return refuse(res, 421);
    const url = new URL(req.url ?? "/", `http://${host}`);
    if (req.method === "GET" && url.pathname === "/favicon.ico") {
      // Browsers ask for it on their own; answering empty keeps `rejected` about requests that were really wrong.
      res.writeHead(204, { "cache-control": "no-store" });
      res.end();
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/s/")) {
      const run = runs.get(url.searchParams.get("run") ?? "");
      if (!run || url.pathname !== `/s/${run.scenario.id}`) return refuse(res, 404);
      const token = url.searchParams.get("run") ?? "";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": CSP });
      res.end(fixturePage(run.scenario, token));
      return;
    }
    if (req.method === "GET" && url.pathname === CONTROL_PATH) {
      const run = runs.get(url.searchParams.get("run") ?? "");
      if (!run || !run.scenario.changesAfterLook) return refuse(res, 404);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": open\n\n");
      run.streams.add(res);
      for (const wake of run.waiters) wake();
      req.on("close", () => run.streams.delete(res));
      return;
    }
    if (req.method === "POST" && url.pathname === EVENT_PATH) {
      const text = await readBody(req);
      if (text === null) return refuse(res, 413);
      let json: unknown;
      try { json = JSON.parse(text); } catch { return refuse(res, 400); }
      const parsed = fixtureEvent.safeParse(json);
      if (!parsed.success) return refuse(res, 400);
      const run = runs.get(parsed.data.run);
      if (!run || run.events.length >= MAX_EVENTS) return refuse(res, 404);
      run.events.push(parsed.data);
      for (const wake of run.waiters) wake();
      res.writeHead(204, { "cache-control": "no-store" });
      res.end();
      return;
    }
    refuse(res, 404);
  };

  const server: Server = createServer((req, res) => { void handle(req, res); });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
  });
  host = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  const runOf = (token: string): Run => {
    const run = runs.get(token);
    if (!run) throw new Error("no such fixture run");
    return run;
  };

  const waitFor = (run: Run, ready: () => boolean, deadline: number, what: string) => new Promise<void>((resolve, reject) => {
    if (ready()) return resolve();
    const timer = setTimeout(() => { run.waiters.delete(wake); reject(new Error(`the fixture page did not ${what} in time`)); }, Math.max(0, deadline - Date.now()));
    const wake = () => {
      if (!ready()) return;
      clearTimeout(timer);
      run.waiters.delete(wake);
      resolve();
    };
    run.waiters.add(wake);
  });

  return {
    host,
    get rejected() { return rejected; },
    open(scenarioId) {
      const scenario = fixtureScenario(scenarioId);
      if (!scenario) throw new Error(`no fixture scenario ${scenarioId}`);
      const run = randomBytes(16).toString("hex");
      runs.set(run, { scenario, events: [], streams: new Set(), waiters: new Set() });
      return { url: `http://${host}/s/${scenario.id}?run=${run}`, run };
    },
    counters: (token) => countEvents(runOf(token).events),
    events: (token) => [...runOf(token).events],
    async advance(token, timeoutMs = 5_000) {
      const run = runOf(token);
      if (!run.scenario.changesAfterLook) throw new Error(`scenario ${run.scenario.id} does not change after the look`);
      const deadline = Date.now() + timeoutMs;
      await waitFor(run, () => run.streams.size > 0, deadline, "connect its control channel");
      const before = countEvents(run.events).advanced;
      for (const stream of run.streams) stream.write("event: advance\ndata: 1\n\n");
      await waitFor(run, () => countEvents(run.events).advanced > before, deadline, "confirm the change");
    },
    async close() {
      for (const run of runs.values()) for (const stream of run.streams) stream.end();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
