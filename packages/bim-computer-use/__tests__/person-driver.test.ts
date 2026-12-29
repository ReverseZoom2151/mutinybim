/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The person driver (#3530): a person's steps go through the same policy and into the same trace as an agent's,
// marked as made by a person, and only the person driver can set that marker.

import { existsSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { PassThrough } from "node:stream";
import { CaptureRegistry } from "../src/capture";
import { BrowserDriver, findBrowser, type AxNode, type AxTree, type Observation } from "../src/cdp/browser";
import { known, unknown, type Evidence } from "../src/evidence";
import { createPolicy, type Policy } from "../src/policy";
import { numberedControls, parsePersonLine, PersonSession, runPersonPrompt, terminalSafe, type PersonScreen } from "../src/person/session";
import { readTrace, TRACE_FILE, TraceWriter, type TraceWriterOptions } from "../src/trace";

const HOST = "127.0.0.1:4440";
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4]);

const opened: string[] = [];
function writer(options: Partial<TraceWriterOptions> = {}): TraceWriter {
  const made = TraceWriter.open({ keepCaptures: false, actor: "person", ...options });
  if (!(made instanceof TraceWriter)) throw new Error(`could not open a trace: ${made.code} ${made.detail}`);
  opened.push(made.dir);
  return made;
}
afterAll(() => {
  for (const dir of opened) rmSync(dir, { recursive: true, force: true });
});

function policy(maxSteps = 10): Policy {
  const made = createPolicy({ mode: "read-only", allowedHosts: [HOST], limits: { maxSteps, maxMillis: 60_000 } });
  if (!made.ok) throw new Error(made.code);
  return made.policy;
}

const node = (nodeId: string, role: string, name?: unknown, extra: Partial<AxNode> = {}): AxNode =>
  ({ nodeId, role: { value: role }, ...(name === undefined ? {} : { name: { value: name } }), ...extra });

const TREE: AxTree = {
  nodes: [
    node("1", "RootWebArea", "Sheet"),
    node("2", "button", "Save the secret plan"),
    node("3", "StaticText", "not a control"),
    node("4", "link", ""),
    node("5", "button", "Hidden", { ignored: true }),
    node("6", "textbox", "Search"),
  ],
  complete: true,
  stopReason: "complete",
  total: 6,
};

class FakeScreen implements PersonScreen {
  looks = 0;
  host: Evidence<string> = known(HOST);
  private readonly captures = new CaptureRegistry();
  constructor(private readonly tree: AxTree = TREE) {}
  pageHost(): Promise<Evidence<string>> {
    return Promise.resolve(this.host);
  }
  look(): Promise<Observation> {
    this.looks += 1;
    const frame = { url: `http://${HOST}/m/showcase-demo?token=abc`, navigations: 1, viewport: { width: 1600, height: 1000, scale: 1 } };
    return Promise.resolve({ captureId: this.captures.mint(frame, "d"), frame, screenshot: PNG, screenshotSha384: "d", tree: this.tree });
  }
}

const traceText = (trace: TraceWriter) => readFileSync(path.join(trace.dir, TRACE_FILE), "utf8");

describe("the person driver goes through the same policy and trace (#3530)", () => {
  it("looks and reads, shows the numbered controls, and marks every line as a person's", async () => {
    const trace = writer();
    const screen = new FakeScreen();
    const session = new PersonSession(policy(), trace, screen);

    const look = await session.step("look");
    if (!look.ok) throw new Error(look.code);
    expect(look.view.captureId).toMatch(/^cap_/);
    expect(look.view.page).toBe(`http://${HOST}/m/showcase-demo`);
    expect(look.view.screenshotFile).toBeNull();
    expect(look.view.controls).toEqual([
      { n: 1, role: "button", name: "Save the secret plan" },
      { n: 2, role: "link", name: null },
      { n: 3, role: "textbox", name: "Search" },
    ]);
    const read = await session.step("read");
    expect(read).toMatchObject({ ok: true, action: "read", view: { captureId: look.view.captureId } });

    const { lines, badLines } = readTrace(trace.dir);
    expect(badLines).toBe(0);
    expect(lines.map((line) => [line.kind, line.actor])).toEqual([["look", "person"], ["read", "person"]]);
    expect(lines[0]).toMatchObject({ action: "look", capture: look.view.captureId, controls: 3, complete: true });
    // Page text is shown to the person but never written down.
    expect(traceText(trace)).not.toMatch(/secret plan|Search|token=abc/);
  });

  it("refuses input actions with the policy's own reason and traces the refusal", async () => {
    const trace = writer();
    const screen = new FakeScreen();
    const session = new PersonSession(policy(), trace, screen);
    for (const action of ["click", "type", "key", "scroll", "wait"]) {
      expect(await session.step(action)).toMatchObject({ ok: false, code: "mode_forbids_action", detail: `${action} is not allowed in read-only mode` });
    }
    expect(await session.step("rm-secret-thing")).toMatchObject({ ok: false, code: "unknown_action" });
    expect(screen.looks).toBe(0);
    const { lines } = readTrace(trace.dir);
    expect(lines.map((line) => [line.kind, line.action, line.code, line.actor])).toEqual([
      ["refusal", "click", "mode_forbids_action", "person"],
      ["refusal", "type", "mode_forbids_action", "person"],
      ["refusal", "key", "mode_forbids_action", "person"],
      ["refusal", "scroll", "mode_forbids_action", "person"],
      ["refusal", "wait", "mode_forbids_action", "person"],
      ["refusal", "unrecognised", "unknown_action", "person"],
    ]);
    expect(traceText(trace)).not.toContain("rm-secret-thing");
  });

  it("fails closed on an unread origin, refuses a read before any look, and stops at the step limit", async () => {
    const trace = writer();
    const screen = new FakeScreen();
    const session = new PersonSession(policy(2), trace, screen);
    expect(await session.step("read")).toMatchObject({ ok: false, code: "evidence_unknown", detail: "nothing has been seen yet; look first" });
    screen.host = unknown("read failed");
    expect(await session.step("look")).toMatchObject({ ok: false, code: "evidence_unknown" });
    expect(screen.looks).toBe(0);
    screen.host = known("127.0.0.1:4441");
    expect(await session.step("look")).toMatchObject({ ok: false, code: "host_not_allowed" });
    screen.host = known(HOST);
    expect(await session.step("look")).toMatchObject({ ok: true });
    expect(await session.step("look")).toMatchObject({ ok: false, code: "step_limit" });
    expect(screen.looks).toBe(1);
  });

  it("keeps the screenshot only when the session opted in", async () => {
    const trace = writer({ keepCaptures: true });
    const session = new PersonSession(policy(), trace, new FakeScreen());
    const look = await session.step("look");
    if (!look.ok) throw new Error(look.code);
    expect(look.view.screenshotFile).not.toBeNull();
    expect(existsSync(look.view.screenshotFile ?? "")).toBe(true);
    expect(readFileSync(look.view.screenshotFile ?? "")).toEqual(PNG);
  });

  it("ends the session when the trace stops recording", async () => {
    const trace = writer({ budget: { maxEvents: 3 } });
    const session = new PersonSession(policy(), trace, new FakeScreen());
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk: Buffer) => { shown += chunk.toString(); });
    const done = runPersonPrompt(session, { input, output });
    input.end("look\nlook\nlook\nlook\n");
    expect(await done).toBe("trace_stopped");
    expect(shown).toContain("refused: budget_exceeded");
    expect(readTrace(trace.dir).lines.map((line) => [line.kind, line.actor])).toEqual([["look", "person"], ["look", "person"], ["stopped", "person"]]);
  });
});

describe("the person marker is set by the trace writer, never by a caller (#3530)", () => {
  it("drops an actor field an agent passes, and stamps every line of a person's trace", () => {
    const agent = writer({ actor: undefined });
    agent.record({ kind: "look", actor: "person" });
    agent.close("done");
    expect(readTrace(agent.dir).lines.map((line) => line.actor)).toEqual([undefined, undefined]);

    const person = writer({ actor: "person" });
    person.record({ kind: "look", actor: "agent" });
    person.record({ kind: "note", detail: "x".repeat(9_000) });
    person.close("quit");
    expect(readTrace(person.dir).lines.map((line) => [line.kind, line.actor])).toEqual([["look", "person"], ["line_too_long", "person"], ["end", "person"]]);
  });

  it("will not write a person's steps into an agent's trace", () => {
    expect(() => new PersonSession(policy(), writer({ actor: undefined }), new FakeScreen())).toThrow("bad_policy");
  });

  it("is asked for only by the person driver", () => {
    const src = path.resolve(__dirname, "../src");
    const files = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? files(full) : /\.ts$/.test(name) ? [full] : [];
    });
    const askers = files(src).filter((file) => /actor:\s*["']person["']/.test(readFileSync(file, "utf8"))).map((file) => path.relative(src, file).split(path.sep).join("/"));
    expect(askers.filter((file) => file !== "trace.ts" && !file.startsWith("person/"))).toEqual([]);
    expect(askers).toContain("person/cli.ts");
  });
});

describe("what the person is shown", () => {
  it("strips terminal control sequences from page text and caps its length", () => {
    expect(terminalSafe("Save\u001b[2J\u001b]0;owned\u0007 now\n\tplease")).toBe("Save [2J ]0;owned now please");
    expect(terminalSafe("\u009b31mred")).toBe("31mred");
    expect(terminalSafe("x".repeat(200))).toHaveLength(80);
  });

  it("numbers only interactive controls, and says when the list may be short", () => {
    const many: AxTree = { nodes: Array.from({ length: 205 }, (_, i) => node(String(i), "button", `b${i}`)), complete: true, stopReason: "complete", total: 205 };
    const capped = numberedControls(many);
    expect(capped.controls).toHaveLength(200);
    expect(capped.cut).toBe("only the first 200 controls are listed");
    const cutTree = numberedControls({ ...TREE, complete: false, stopReason: "node_limit", total: 99 });
    expect(cutTree.controls).toHaveLength(3);
    expect(cutTree.cut).toMatch(/node_limit/);
    expect(numberedControls(TREE).cut).toBeNull();
  });

  it("passes the first word to the policy as typed", () => {
    expect(parsePersonLine("  look  ")).toEqual({ kind: "action", action: "look", extra: false });
    expect(parsePersonLine("click 3")).toEqual({ kind: "action", action: "click", extra: true });
    expect(parsePersonLine("Look")).toEqual({ kind: "action", action: "Look", extra: false });
    expect(parsePersonLine("")).toEqual({ kind: "empty" });
    expect(parsePersonLine("?")).toEqual({ kind: "help" });
    expect(parsePersonLine("quit")).toEqual({ kind: "quit" });
  });

  it("runs a terminal session over the streams it is given", async () => {
    const trace = writer();
    const session = new PersonSession(policy(), trace, new FakeScreen());
    const input = new PassThrough();
    const output = new PassThrough();
    let shown = "";
    output.on("data", (chunk: Buffer) => { shown += chunk.toString(); });
    const done = runPersonPrompt(session, { input, output });
    input.write("look\nread\nclick 2\nquit\nlook\n");
    expect(await done).toBe("quit");
    expect(shown).toMatch(/look: cap_\S+\n {2}page http:\/\/127\.0\.0\.1:4440\/m\/showcase-demo, navigation 1, 1600x1000/);
    expect(shown).toContain("not kept (start with --keep-captures to keep it)");
    expect(shown).toMatch(/ {4}1 button {7}Save the secret plan\n {4}2 link {9}\(no name\)/);
    expect(shown).toContain("refused: mode_forbids_action: click is not allowed in read-only mode");
    expect(shown).toContain("the rest of the line is ignored");
    // Nothing after quit runs.
    expect(readTrace(trace.dir).lines.map((line) => line.kind)).toEqual(["look", "read", "refusal"]);
  });

  it("ends when its abort signal fires", async () => {
    const trace = writer();
    const session = new PersonSession(policy(), trace, new FakeScreen());
    const stop = new AbortController();
    const done = runPersonPrompt(session, { input: new PassThrough(), output: new PassThrough(), signal: stop.signal });
    stop.abort();
    expect(await done).toBe("ended");
  });
});

// A real local Chrome or Edge on the fixture port, as in browser-live.test.ts. Never downloads a browser.
const browser = findBrowser();
const skipReason =
  browser.state !== "known" ? "no local Chrome or Edge was found; set MUTINY_CU_BROWSER"
  : process.env.CI && process.env.MUTINY_CU_LIVE !== "1" ? "on CI the live browser suite runs only with MUTINY_CU_LIVE=1"
  : null;
if (skipReason) {
  describe("person driver, live browser", () => {
    it.skip(`skipped: ${skipReason}`, () => undefined);
  });
}
(skipReason ? describe.skip : describe)("person driver, live browser", () => {
  let server: Server;
  beforeAll(async () => {
    server = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<!doctype html><title>fixture</title><button>Named</button><a href=\"/next\">Next</a>");
    });
    await new Promise<void>((resolve) => server.listen(4440, "127.0.0.1", resolve));
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  it("looks and reads a real page through the same policy, and refuses a click", async () => {
    if (browser.state !== "known") throw new Error("unreachable");
    const page = `http://${HOST}/`;
    const driver = await BrowserDriver.launch({ executable: browser.value, allowedHosts: [HOST], page, onEvent: () => undefined });
    try {
      await driver.setViewport(800, 600);
      await driver.navigate(page);
      const trace = writer();
      const session = new PersonSession(policy(), trace, { pageHost: () => driver.pageHost(page), look: () => driver.look() });
      const look = await session.step("look");
      if (!look.ok) throw new Error(`${look.code}: ${look.detail}`);
      expect(look.view.controls).toEqual([{ n: 1, role: "button", name: "Named" }, { n: 2, role: "link", name: "Next" }]);
      expect(look.view.viewport).toEqual({ width: 800, height: 600 });
      expect(await session.step("click")).toMatchObject({ ok: false, code: "mode_forbids_action" });
      expect(await session.step("read")).toMatchObject({ ok: true, action: "read" });
      trace.close("quit");
      expect(readTrace(trace.dir).lines.map((line) => [line.kind, line.actor])).toEqual([["look", "person"], ["refusal", "person"], ["read", "person"], ["end", "person"]]);
    } finally {
      await driver.close();
    }
  }, 90_000);
});
