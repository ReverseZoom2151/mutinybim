/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { type AxNode, type AxTree } from "../src/cdp/browser";
import { checkColourSource, checkControlContrast, checkPaper, checkUnnamedControls, contrastRatio, isDataSwatch } from "../src/qc/checks";
import { type ControlSnapshot } from "../src/qc/page-scripts";
import { overallOutcome, qcReport } from "../src/qc/report";
import { qcTarget } from "../src/qc/runner";

const node = (nodeId: string, role: string, name?: string, ignored = false): AxNode => ({
  nodeId, ignored, role: { value: role }, ...(name === undefined ? {} : { name: { value: name } }),
});
const tree = (nodes: AxNode[], complete = true): AxTree => ({ nodes, complete, stopReason: complete ? "complete" : "node_limit", total: complete ? nodes.length : nodes.length + 500 });

describe("unnamed controls (#3447, #3498)", () => {
  it("passes on a complete tree where every control has a name", () => {
    expect(checkUnnamedControls(tree([node("1", "button", "Save"), node("2", "link", "Help"), node("3", "generic", "")])).status).toBe("pass");
  });

  it("fails with the controls that have no name, ignoring hidden nodes", () => {
    const result = checkUnnamedControls(tree([node("1", "button", ""), node("2", "button", "", true), node("3", "textbox", "  ")]));
    expect(result.status).toBe("fail");
    expect(result.findings.map((finding) => finding.what)).toEqual(["a button with no accessible name (node 1)", "a textbox with no accessible name (node 3)"]);
  });

  it("is unknown, never a pass, on a truncated snapshot", () => {
    const result = checkUnnamedControls(tree([node("1", "button", "Save")], false));
    expect(result.status).toBe("unknown");
    expect(result.notRead).toMatch(/node_limit/);
  });

  it("still reports what it found on a truncated snapshot", () => {
    expect(checkUnnamedControls(tree([node("1", "button", "")], false)).status).toBe("fail");
  });

  it("refuses to certify absent or malformed trees and catches unnamed native controls", () => {
    expect(checkUnnamedControls(tree([])).status).toBe("unknown");
    expect(checkUnnamedControls(tree([{ nodeId: "1" }])).status).toBe("unknown");
    expect(checkUnnamedControls(tree([node("1", "ComboBoxSelect", "")])).status).toBe("fail");
  });

  it("is unknown when a name could not be read", () => {
    expect(checkUnnamedControls(tree([node("1", "button")])).status).toBe("unknown");
  });
});

const control = (fg: [number, number, number], bg: ControlSnapshot["bg"], fontSize = 14, fontWeight = 400): ControlSnapshot => ({
  testid: "x", tag: "button", role: null, rect: { x: 0, y: 0, width: 10, height: 10 }, fg, fgAlpha: 1, bg, fontSize, fontWeight,
});

describe("control contrast", () => {
  it("measures WCAG ratios", () => {
    expect(contrastRatio([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrastRatio([119, 119, 119], [255, 255, 255])).toBeCloseTo(4.48, 2);
  });

  it("fails below 4.5:1, or 3:1 for large text", () => {
    const grey: [number, number, number] = [119, 119, 119];
    const white = { state: "known" as const, rgb: [255, 255, 255] as [number, number, number] };
    expect(checkControlContrast([control(grey, white)], false).status).toBe("fail");
    expect(checkControlContrast([control(grey, white, 24)], false).status).toBe("pass");
    expect(checkControlContrast([control(grey, white, 19, 700)], false).status).toBe("pass");
  });

  it("is unknown when a background cannot be read or nothing was measured", () => {
    expect(checkControlContrast([control([0, 0, 0], { state: "unknown", why: "background image" })], false).status).toBe("unknown");
    expect(checkControlContrast([], false).status).toBe("unknown");
    expect(checkControlContrast([control([0, 0, 0], { state: "known", rgb: [255, 255, 255] })], true).status).toBe("unknown");
  });
});

describe("colour source and paper", () => {
  it("flags inline colours that bypass --mutiny-* variables, and is unknown when capped", () => {
    expect(checkColourSource([], false).status).toBe("pass");
    expect(checkColourSource([{ testid: "chip", tag: "span", prop: "background-color" }], false).status).toBe("fail");
    expect(checkColourSource([], true).status).toBe("unknown");
  });

  it("lists a decorative data swatch as not checked, neither a pass nor a fail for it", () => {
    // OrganizationStatusBar's dot: aria-hidden, no text, 10 px, its background the work group's own colour.
    const dot = { testid: "active-group", tag: "span", prop: "background-color", element: { ariaHidden: true, hasText: false, width: 10, height: 10, props: ["background-color"] } };
    const result = checkColourSource([dot], false);
    expect(result.status).toBe("pass");
    expect(result.findings).toEqual([]);
    expect(result.notRead).toBe("data colour (not checked): active-group span background-color");
    expect(result.summary).toMatch(/1 data colour swatch\(es\) were not checked/);
    // A real finding beside it still fails, and the swatch is still named.
    const chip = { testid: "chip", tag: "span", prop: "color" };
    const both = checkColourSource([dot, chip], false);
    expect(both.status).toBe("fail");
    expect(both.findings.map((f) => f.testid)).toEqual(["chip"]);
    expect(both.notRead).toMatch(/data colour \(not checked\): active-group/);
    expect(checkColourSource([dot], true)).toMatchObject({ status: "unknown", notRead: expect.stringMatching(/styled-element cap; data colour/) });
  });

  it("still fails a literal colour on text, a larger box, a visible element or a foreground colour", () => {
    const swatch = { ariaHidden: true, hasText: false, width: 10, height: 10, props: ["background-color"] };
    const cases = [
      { prop: "background-color", element: { ...swatch, hasText: true } },
      { prop: "background-color", element: { ...swatch, width: 25 } },
      { prop: "background", element: { ...swatch, height: 40 } },
      { prop: "background-color", element: { ...swatch, ariaHidden: false } },
      { prop: "color", element: { ...swatch, props: ["color"] } },
      { prop: "background-color", element: { ...swatch, props: ["background-color", "border-color"] } },
      { prop: "fill", element: { ...swatch, props: ["fill"] } },
      { prop: "background-color" },
    ];
    for (const item of cases) {
      const result = checkColourSource([{ testid: "box", tag: "span", ...item }], false);
      expect(result.status).toBe("fail");
      expect(result.notRead).toBeUndefined();
    }
    expect(isDataSwatch({ testid: "dot", tag: "span", prop: "background", element: { ...swatch, width: 24, height: 24, props: ["background"] } })).toBe(true);
  });

  it("wants white paper with no near-white text, in both themes", () => {
    const paper = { state: "known" as const, rect: { x: 0, y: 0, width: 10, height: 10 }, bg: [255, 255, 255] as [number, number, number], bgAlpha: 1, texts: 10, nearWhite: 0, unreadable: 0, textsCapped: false };
    expect(checkPaper(paper).status).toBe("pass");
    expect(checkPaper({ ...paper, bg: [30, 30, 30] }).status).toBe("fail");
    expect(checkPaper({ ...paper, nearWhite: 2 }).status).toBe("fail");
    expect(checkPaper({ ...paper, unreadable: 1 }).status).toBe("unknown");
    expect(checkPaper({ state: "absent" }).status).toBe("unknown");
  });
});

describe("report", () => {
  it("never folds an unknown into a pass", () => {
    expect(overallOutcome(["pass", "pass"])).toBe("pass");
    expect(overallOutcome(["pass", "unknown"])).toBe("unknown");
    expect(overallOutcome(["unknown", "fail"])).toBe("fail");
    expect(overallOutcome([])).toBe("unknown");
  });

  it("has a schema a reader can check", () => {
    const digest = "a".repeat(96);
    const report = {
      version: 1, tool: "bim-computer-use qc", mode: "read-only", startedAt: "2026-12-28T00:00:00.000Z", finishedAt: "2026-12-28T00:00:30.000Z",
      target: { page: "http://127.0.0.1:3197/m/showcase-demo", sheet: "C-104" }, browser: "Chrome/1", policyDigest: digest, outcome: "unknown",
      captures: [{ captureId: "cap_00_01", scheme: "dark", width: 1600, part: "viewport", file: `blobs/${digest}.png`, sha384: digest, bytes: 10 }],
      checks: [{ id: "unnamed-controls", scheme: "dark", width: 1600, status: "unknown", summary: "cut", findings: [], notRead: "node_limit" }],
      notChecked: [], pageErrors: [], refusals: [],
    };
    expect(qcReport.safeParse(report).success).toBe(true);
    expect(qcReport.safeParse({ ...report, mode: "interact" }).success).toBe(false);
    expect(qcReport.safeParse({ ...report, policyDigest: "abc" }).success).toBe(false);
  });
});

describe("QC target", () => {
  it("opens one sheet of an editor model on loopback", () => {
    const target = qcTarget("http://127.0.0.1:3197/m/showcase-demo?branch=x", "C-104");
    expect(target.ok && target.page.href).toBe("http://127.0.0.1:3197/m/showcase-demo?view=sheet&sheet=C-104");
    expect(target.ok && target.policy.allowedHosts).toEqual(["127.0.0.1:3197"]);
  });

  it.each([
    ["https://mutinybim.example/m/showcase-demo", "C-104", "scheme_not_allowed"],
    ["http://mutinybim.example/m/showcase-demo", "C-104", "host_not_loopback"],
    ["http://192.168.1.4:3197/m/showcase-demo", "C-104", "host_not_loopback"],
    ["http://127.0.0.1:3197/api/models", "C-104", "bad_url"],
    ["file:///C:/model.html", "C-104", "scheme_not_allowed"],
    ["http://127.0.0.1:3197/m/showcase-demo", "C-104; drop", "bad_url"],
  ])("refuses %s %s", (url, sheet, expected) => {
    const target = qcTarget(url, sheet);
    expect(target.ok ? "ok" : target.code).toBe(expected);
  });
});
