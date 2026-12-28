/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { checkDemo, demoOrigin } from "../capture-guard";
import { captureScreen } from "../capture";

const base = "http://127.0.0.1:3095";
const run = "272ed5bb-51bd-435c-b02c-cb3adf850920";
const receipt = { run, authority: "in-process", model: "showcase-demo", connections: 1, sheetId: null };
const url = base + "/m/showcase-demo?view=plan";
const nodes = [{ nodeId: "1", role: { value: "button" }, name: { value: "Sheets" } }];

function fixture() {
  const active = { page: url, saved: true, open: "plan", finder: true };
  const frame = { id: "main", loaderId: "doc", url };
  const guard = jest.spyOn(globalThis, "fetch").mockImplementation(async () => Response.json(receipt));
  const controls: string[] = [];
  const save = jest.fn(async () => {});
  const cdp = { close() {}, async send(method: string, params: object = {}) {
    switch (method) {
      case "Page.enable": case "Accessibility.enable": return {};
      case "Page.navigate": return { frameId: "main", loaderId: "doc" };
      case "Page.getFrameTree": return { frameTree: { frame } };
      case "Page.createIsolatedWorld": return { executionContextId: 12 };
      case "Runtime.evaluate": return { result: { value: active } };
      case "DOM.getDocument": return { root: { backendNodeId: 1 } };
      case "Accessibility.queryAXTree": return { nodes: [{ backendDOMNodeId: 10 }] };
      case "DOM.resolveNode": return { object: { objectId: "button" } };
      case "Runtime.callFunctionOn": controls.push(method); return { result: { value: true } };
      case "Input.insertText": expect(params).toEqual({ text: "duct" }); controls.push(method); return {};
      case "Accessibility.getFullAXTree":
        return { nodes };
      default: throw new Error(method);
    }
  } };
  return { cdp, controls, save, guard, active, frame };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); jest.restoreAllMocks(); });

test.each(["https://127.0.0.1:3095", "http://example.org", base + "/project", base + "?other", base + "#x", "http://u@127.0.0.1:3095", "file:///tmp"])("rejects %s before any contact", async candidate => {
  const { guard } = fixture();
  await expect(checkDemo(candidate)).rejects.toThrow();
  expect(guard).not.toHaveBeenCalled();
});

test("a bare origin must serve an unused opt-in demo", async () => {
  const { guard } = fixture();
  expect(demoOrigin(base + "/")).toBe(base);
  await expect(checkDemo(base)).rejects.toThrow();
  guard.mockResolvedValueOnce(Response.json({ ...receipt, connections: 0 }));
  expect(await checkDemo(base)).toBe(run);
  expect(guard).toHaveBeenCalledWith(base + "/debug/showcase-qc", expect.objectContaining({ credentials: "omit", redirect: "error" }));
});

test("only an exact fresh editor, focused tool search and complete tree can reach the writer", async () => {
  const { cdp, controls, save } = fixture();
  const result = captureScreen(cdp, base, run, "find-a-tool", save);
  await jest.runAllTimersAsync();
  await result;
  expect(controls).toEqual(["Runtime.callFunctionOn", "Input.insertText"]);
  expect(save).toHaveBeenCalledWith(nodes);
});

test.each(["authority", "model", "frame", "other-page", "finder", "before-write"])("refuses a changed %s before further input or writes", async change => {
  const { cdp, controls, save, guard, frame, active } = fixture();
  if (change === "authority") guard.mockImplementation(async () => Response.json({ ...receipt, authority: "external" }));
  if (change === "model") guard.mockImplementation(async () => Response.json({ ...receipt, model: "other" }));
  if (change === "frame") frame.url = base + "/m/other";
  if (change === "other-page") active.page = base + "/m/other";
  if (change === "finder") active.finder = false;
  if (change === "before-write") {
    const send = cdp.send;
    let trees = 0;
    cdp.send = async (method, params) => {
      const answer = await send(method, params);
      if (method === "Accessibility.getFullAXTree" && ++trees === 3) frame.loaderId = "new";
      return answer;
    };
  }
  const result = expect(captureScreen(cdp, base, run, "find-a-tool", save)).rejects.toThrow();
  await jest.runAllTimersAsync();
  await result;
  expect(save).not.toHaveBeenCalled();
  expect(controls).toEqual(change === "finder" ? ["Runtime.callFunctionOn"] : change === "before-write" ? ["Runtime.callFunctionOn", "Input.insertText"] : []);
});
