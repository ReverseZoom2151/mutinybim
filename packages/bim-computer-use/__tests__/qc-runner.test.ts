/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { BrowserDriver } from "../src/cdp/browser";
import { runQc } from "../src/qc/runner";
import { TraceWriter } from "../src/trace";
import fs from "node:fs";
import { refuse } from "../src/refusal";

const url = "http://127.0.0.1:3095/m/showcase-demo";
const proof = { run: "272ed5bb-51bd-435c-b02c-cb3adf850920", model: "showcase-demo", authority: "in-process", sheetId: "c104" };
const rect = { x: 10, y: 10, width: 120, height: 80 };
const paper = { state: "known", rect, bg: [255,255,255], bgAlpha: 1, texts: 3, nearWhite: 0, unreadable: 0, textsCapped: false };
const controls = [{ rect, role: null, tag: "button", testid: "tool", fg: [0,0,0], bg: { state: "known", rgb: paper.bg }, fgAlpha: 1, fontWeight: 400, fontSize: 14 }];
const png = Buffer.from([137,80,78,71,13,10,26,10,0]);
const input = () => ({ url, sheet: "C-104", parent, readyTimeoutMs: 500, browser: path.join(parent, "chromium") });
let parent: string;

function synthetic() {
  // Simulate a private destination for this run only. A sandbox may place its temp folder under a checkout.
  fs.writeFileSync(path.join(parent, "chromium"), "synthetic executable placeholder");
  const exists = fs.existsSync;
  const marker = path.join(fs.realpathSync(tmpdir()), ".git");
  jest.spyOn(fs, "existsSync").mockImplementation(file => file !== marker && exists(file));
  let scheme = "light", width = 1600, count = 0, navigated = false;
  const receipt = jest.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json({ ...proof, connections: 1 }));
  receipt.mockResolvedValueOnce(Response.json({ ...proof, connections: 0 }));
  const driver = {
    product: "Chromium", errors: [{ source: "console", text: "PRIVATE_CONSOLE" }],
    async navigate() { navigated = true; }, async close() {}, async setViewport(w: number) { width = w; }, async setColorScheme(s: string) { scheme = s; },
    // The fresh tab is about:blank, which has no http origin, until the sheet opens.
    pageHost: jest.fn(async () => navigated ? { state: "known", value: "127.0.0.1:3095" } : { state: "absent" }),
    ready: jest.fn(async () => ({ saved: true, idle: true, open: "sheet:c104", scheme, paper: true })),
    settle: jest.fn(async () => true),
    snapshot: jest.fn(async () => ({ controls, controlsCapped: false, inline: [], styledCapped: false, paper, toolbar: rect, toolbarId: "ribbon-commands", viewport: { width, height: 1000 } })),
    screenshot: jest.fn(async () => png),
    look: jest.fn(async (allow: () => Promise<void>) => {
      await allow();
      return { captureId: "cap_" + ++count, screenshot: png, frame: { url, navigations: 1 },
        tree: { nodes: [{ nodeId: "1", role: { value: "button" }, name: { value: "PRIVATE_AX" } }], complete: true, stopReason: "complete", total: 1 } };
    }),
  };
  const launch = jest.spyOn(BrowserDriver, "launch").mockResolvedValue(driver as unknown as BrowserDriver);
  return { driver, receipt, launch };
}

beforeEach(() => { parent = mkdtempSync(path.join(tmpdir(), "qc-offline-")); });
afterEach(() => { jest.restoreAllMocks(); rmSync(parent, { recursive: true, force: true }); });

test("a full run records all twelve verified captures without console or tree data", async () => {
  const { driver } = synthetic();
  const result = await runQc(input());
  expect(result.outcome).toBe("pass");
  expect(result.report?.captures).toHaveLength(12);
  expect(result.report?.checks).toHaveLength(16);
  expect(result.report?.captures.filter(c => c.part === "toolbar").every(c => c.toolbarId === "ribbon-commands")).toBe(true);
  expect(driver.look).toHaveBeenCalledTimes(4);
  expect(driver.screenshot).toHaveBeenCalledTimes(8);
  expect(readdirSync(path.join(result.dir!, "blobs")).every(f => f.endsWith(".png"))).toBe(true);
  for (const file of ["trace.jsonl", "report.json"]) expect(readFileSync(path.join(result.dir!, file), "utf8")).not.toContain("PRIVATE_");
});

test("no browser for a non-demo model, wrong authority or source-tree parent", async () => {
  const { launch, receipt } = synthetic();
  expect((await runQc({ ...input(), url: "http://127.0.0.1:3095/m/other" })).outcome).toBe("error");
  const repo = path.join(parent, "checkout");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const nested = path.join(repo, "nested");
  fs.mkdirSync(nested);
  expect((await runQc({ ...input(), parent: nested })).outcome).toBe("error");
  const link = path.join(parent, "linked");
  symlinkSync(nested, link, "junction");
  expect((await runQc({ ...input(), parent: link })).outcome).toBe("error");
  receipt.mockReset().mockResolvedValue(Response.json({ ...proof, authority: "external", connections: 0 }));
  expect((await runQc(input())).outcome).toBe("error");
  expect(launch).not.toHaveBeenCalled();
});

test.each(["timeout", "moved", "restarted", "wrong sheet", "wrong theme", "unsettled"])("no saved capture for %s", async kind => {
  const { driver, receipt } = synthetic();
  if (kind === "moved") driver.pageHost.mockResolvedValue({ state: "unknown", value: "" });
  if (kind === "restarted") receipt.mockImplementation(async () => Response.json({ ...proof, run: "272ed5bb-51bd-435c-b02c-cb3adf850921", connections: 1 }));
  if (kind === "wrong sheet" || kind === "wrong theme") driver.ready.mockResolvedValue({ saved: true, idle: true, open: kind === "wrong sheet" ? "sheet:a101" : "sheet:c104", scheme: "dark", paper: true });
  if (kind === "unsettled") driver.settle.mockResolvedValue(false);
  const result = await runQc({ ...input(), ...(kind === "timeout" ? { readyTimeoutMs: 0 } : {}) });
  expect(result.outcome).not.toBe("pass");
  expect(result.report?.captures).toHaveLength(0);
  expect(result.report?.notChecked.some(n => n.what.includes("dark") && n.what.includes("1024"))).toBe(true);
  expect(driver.look).not.toHaveBeenCalled();
});

test("the sheet's readiness is judged against a baseline read before it opens (#3515)", async () => {
  const { driver } = synthetic();
  const order: string[] = [];
  driver.pageHost.mockImplementation(async () => { order.push("baseline"); return { state: "absent" }; });
  const navigate = driver.navigate;
  driver.navigate = async () => { order.push("navigate"); await navigate(); driver.pageHost.mockResolvedValue({ state: "known", value: "127.0.0.1:3095" }); };
  driver.ready.mockResolvedValueOnce({ saved: false, idle: true, open: "", scheme: "light", paper: false });
  const result = await runQc(input());
  expect(result.outcome).toBe("pass");
  expect(order).toEqual(["baseline", "navigate"]);
  const waits = readFileSync(path.join(result.dir!, "trace.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.kind === "wait");
  expect(waits).toEqual([expect.objectContaining({ baseline: "known", outcome: "verified", status: "confirmed", met: true, polls: 2 })]);
});

test("a page already open before the sheet proves nothing, so the run stops (#3515)", async () => {
  const { driver } = synthetic();
  driver.pageHost.mockResolvedValue({ state: "known", value: "127.0.0.1:3095" });
  const result = await runQc(input());
  expect(result.outcome).toBe("error");
  expect(result.report?.refusals).toContainEqual(expect.objectContaining({ code: "evidence_unknown" }));
  expect(result.report?.captures).toHaveLength(0);
  expect(driver.look).not.toHaveBeenCalled();
  const waits = readFileSync(path.join(result.dir!, "trace.jsonl"), "utf8").trim().split("\n").map(line => JSON.parse(line)).filter(line => line.kind === "wait");
  expect(waits).toEqual([expect.objectContaining({ baseline: "unknown", outcome: "unknown", status: "unverifiable" })]);
});

test("a sheet that never settles times out as a refusal, not a retry (#3515)", async () => {
  const { driver } = synthetic();
  driver.ready.mockResolvedValue({ saved: true, idle: true, open: "sheet:c104", scheme: "light", paper: false });
  const result = await runQc({ ...input(), readyTimeoutMs: 300 });
  expect(result.outcome).toBe("error");
  expect(result.report?.refusals).toContainEqual(expect.objectContaining({ code: "time_limit" }));
  expect(driver.look).not.toHaveBeenCalled();
});

test("a refused last paper capture cannot be a pass", async () => {
  synthetic();
  const put = TraceWriter.prototype.putBlob;
  let writes = 0;
  jest.spyOn(TraceWriter.prototype, "putBlob").mockImplementation(function(this: TraceWriter, bytes, kind) {
    if (++writes === 12) return refuse("budget_exceeded", "last capture refused");
    return put.call(this, bytes, kind);
  });
  const result = await runQc(input());
  expect(result.report?.captures).toHaveLength(11);
  expect(result.outcome).not.toBe("pass");
  expect(result.report?.notChecked).toContainEqual(expect.objectContaining({ what: expect.stringMatching(/paper.*dark.*1024/) }));
});

test("a refusal on the last viewport accounts for all three missing images", async () => {
  const { driver } = synthetic();
  driver.settle.mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  const result = await runQc(input());
  expect(result.outcome).toBe("error");
  expect(result.report?.captures).toHaveLength(9);
  expect(result.report?.notChecked.filter(n => n.what.includes("dark at 1024"))).toHaveLength(3);
});

test("a header cannot stand in for the editor ribbon", async () => {
  const { driver } = synthetic();
  const data = await driver.snapshot();
  driver.snapshot.mockResolvedValue({ ...data, toolbarId: "project-header" });
  const result = await runQc(input());
  expect(result.outcome).not.toBe("pass");
  expect(result.report?.captures).toHaveLength(0);
});

test("a refused report returns error and no report link", async () => {
  synthetic();
  jest.spyOn(TraceWriter.prototype, "writeFile").mockReturnValue(refuse("budget_exceeded", "no room for report"));
  const result = await runQc(input());
  expect(result.outcome).toBe("error");
  expect(result.report?.outcome).toBe("error");
  expect(existsSync(path.join(result.dir!, "report.json"))).toBe(false);
});
