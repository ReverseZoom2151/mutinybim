/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { type AxNode, type AxTree } from "../src/cdp/browser";
import { known, unknown, type Evidence } from "../src/evidence";
import { evaluateCondition, judge, parseExpectation, stepStatus, treeReader, waitFor, type Condition } from "../src/expect";

const node = (nodeId: string, role: string, name?: unknown, childIds?: string[], ignored = false): AxNode => ({
  nodeId, ignored, role: { value: role }, ...(name === undefined ? {} : { name: { value: name } }), ...(childIds ? { childIds } : {}),
});
const tree = (nodes: AxNode[], complete = true): AxTree => ({ nodes, complete, stopReason: complete ? "complete" : "node_limit", total: complete ? nodes.length : nodes.length + 100 });

// Fixed snapshots of an editor toolbar before and after a save.
const editing = tree([
  node("1", "RootWebArea", "Editor", ["2", "4"]),
  node("2", "status", "Save state", ["3"]),
  node("3", "StaticText", "Unsaved changes"),
  node("4", "button", "Save"),
]);
const saved = tree([
  node("1", "RootWebArea", "Editor", ["2", "4"]),
  node("2", "status", "Save state", ["3"]),
  node("3", "StaticText", "All   changes saved"),
  node("4", "button", "Save"),
]);
const withDialog = tree([...saved.nodes, node("9", "alertdialog", "Discard changes?")]);
const cut = (snapshot: AxTree) => tree(snapshot.nodes.slice(0, 2), false);

const savedText: Condition = { text: "All changes saved", within: { role: "status", name: "Save state" } };
const unsavedGone: Condition = { gone: { text: "Unsaved changes" } };

describe("conditions on one look", () => {
  it("finds text, ignoring runs of spaces, and scopes it to one region", () => {
    expect(evaluateCondition(savedText, saved)).toEqual(known(true));
    expect(evaluateCondition(savedText, editing)).toEqual(known(false));
    expect(evaluateCondition({ text: "All changes saved", within: { role: "button", name: "Save" } }, saved)).toEqual(known(false));
  });

  it("matches elements by role and exact name", () => {
    expect(evaluateCondition({ element: { role: "BUTTON", name: "Save" } }, saved)).toEqual(known(true));
    expect(evaluateCondition({ element: { role: "button", name: "Sav" } }, saved)).toEqual(known(false));
    expect(evaluateCondition({ element: { role: "checkbox" } }, saved)).toEqual(known(false));
  });

  it("meets gone only on a complete look", () => {
    expect(evaluateCondition(unsavedGone, saved)).toEqual(known(true));
    expect(evaluateCondition(unsavedGone, editing)).toEqual(known(false));
    // A cut look does not show the text, but that is not proof it has gone.
    expect(evaluateCondition(unsavedGone, cut(editing)).state).toBe("unknown");
    expect(evaluateCondition({ gone: { element: { role: "button", name: "Save" } } }, cut(saved)).state).toBe("unknown");
  });

  it("never reads a cut or unreadable look as false", () => {
    expect(evaluateCondition({ text: "Nowhere" }, cut(saved)).state).toBe("unknown");
    expect(evaluateCondition({ text: "Editor" }, cut(saved))).toEqual(known(true));
    const garbled = tree([node("1", "status", { html: "<b>Saved</b>" })]);
    expect(evaluateCondition({ text: "Saved" }, garbled).state).toBe("unknown");
    expect(evaluateCondition({ gone: { text: "Saved" } }, garbled).state).toBe("unknown");
  });

  it("does not guess a scope it cannot find or tell apart", () => {
    expect(evaluateCondition({ text: "Saved", within: { role: "dialog" } }, saved)).toEqual(known(false));
    expect(evaluateCondition({ gone: { text: "Saved" }, within: { role: "dialog" } }, saved).state).toBe("unknown");
    const twice = tree([node("1", "status", "Save state", ["2"]), node("2", "StaticText", "Saved"), node("3", "status", "Save state")]);
    expect(evaluateCondition({ text: "Saved", within: { role: "status" } }, twice).state).toBe("unknown");
    const missingChild = tree([node("1", "status", "Save state", ["2", "99"]), node("2", "StaticText", "Saved")]);
    expect(evaluateCondition({ text: "Saved", within: { role: "status" } }, missingChild)).toEqual(known(true));
    expect(evaluateCondition({ gone: { text: "Gone" }, within: { role: "status" } }, missingChild).state).toBe("unknown");
    expect(evaluateCondition(savedText, cut(saved)).state).toBe("unknown");
  });

  it("skips nodes hidden from the accessibility tree", () => {
    const hidden = tree([node("1", "StaticText", "Unsaved changes", undefined, true)]);
    expect(evaluateCondition({ text: "Unsaved changes" }, hidden)).toEqual(known(false));
    expect(evaluateCondition(unsavedGone, hidden)).toEqual(known(true));
  });

  it("tells opened and closed dialogs apart, and closed needs a complete look", () => {
    expect(evaluateCondition({ dialog: "opened" }, withDialog)).toEqual(known(true));
    expect(evaluateCondition({ dialog: "closed" }, withDialog)).toEqual(known(false));
    expect(evaluateCondition({ dialog: "closed" }, saved)).toEqual(known(true));
    expect(evaluateCondition({ dialog: "closed" }, cut(saved)).state).toBe("unknown");
  });
});

describe("the closed set of conditions", () => {
  it("accepts each kind with a bounded wait", () => {
    for (const condition of [savedText, unsavedGone, { element: { name: "Save" } }, { gone: { element: { role: "dialog" } } }, { dialog: "opened" }]) {
      expect(parseExpectation({ condition, timeoutMs: 5_000 }).ok).toBe(true);
    }
    expect(parseExpectation({ condition: savedText, timeoutMs: 1 }).ok).toBe(true);
    expect(parseExpectation({ condition: savedText, timeoutMs: 120_000 }).ok).toBe(true);
  });

  it("refuses unknown kinds, unknown keys, blanks and unbounded waits", () => {
    const bad = [
      { condition: { script: "document.title" }, timeoutMs: 100 },
      { condition: { text: "Saved", absent: true }, timeoutMs: 100 },
      { condition: { text: "   " }, timeoutMs: 100 },
      { condition: { element: {} }, timeoutMs: 100 },
      { condition: { dialog: "minimised" }, timeoutMs: 100 },
      { condition: { text: "Saved", dialog: "opened" }, timeoutMs: 100 },
      { condition: savedText, timeoutMs: 0 },
      { condition: savedText, timeoutMs: 120_001 },
      { condition: savedText, timeoutMs: 1.5 },
      { condition: savedText },
      { condition: savedText, timeoutMs: 100, retries: 3 },
    ];
    for (const input of bad) {
      const parsed = parseExpectation(input);
      expect(parsed).toMatchObject({ ok: false, code: "bad_condition", effect: "nothing_sent" });
    }
  });
});

describe("judging a change against its baseline", () => {
  it("confirms only false before and true after", () => {
    expect(judge(known(false), known(true))).toBe("verified");
    expect(judge(known(true), known(true))).toBe("already_true");
    expect(judge(known(false), known(false))).toBe("failed");
    expect(judge(unknown("x"), known(true))).toBe("unknown");
    expect(judge(known(false), unknown("x"))).toBe("unknown");
    expect(stepStatus("verified")).toBe("confirmed");
    expect(stepStatus("already_true")).toBe("unverifiable");
    expect(stepStatus("unknown")).toBe("unverifiable");
    expect(stepStatus("failed")).toBe("sent_and_failed");
  });
});

describe("waiting", () => {
  // A fake clock: sleeping moves time on, so the tests never wait for real.
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => { t += ms; } };
  };
  const reads = (...trees: AxTree[]) => {
    let i = 0;
    return jest.fn(async () => trees[Math.min(i++, trees.length - 1)]!);
  };

  it("is verified when the change appears after the baseline", async () => {
    const look = reads(editing, editing, saved);
    const result = await waitFor(evaluateCondition(savedText, editing), treeReader(savedText, look), { timeoutMs: 1_000, intervalMs: 40, ...clock() });
    expect(result).toEqual({ met: true, outcome: "verified", status: "confirmed", baseline: "known", elapsedMs: 80, polls: 3 });
  });

  it("is already_true, never confirmed, when the text was there before the step", async () => {
    const look = reads(saved);
    const result = await waitFor(evaluateCondition(savedText, saved), treeReader(savedText, look), { timeoutMs: 1_000, ...clock() });
    expect(result).toMatchObject({ met: true, outcome: "already_true", status: "unverifiable", polls: 1 });
  });

  it("fails at the timeout with met false and the time spent, and does not throw", async () => {
    const look = reads(editing);
    const result = await waitFor(known(false), treeReader(savedText, look), { timeoutMs: 250, intervalMs: 100, ...clock() });
    expect(result).toEqual({ met: false, outcome: "failed", status: "sent_and_failed", baseline: "known", elapsedMs: 250, polls: 4 });
  });

  it("is unknown when the change appears on a look that was cut, or after an unreadable baseline", async () => {
    const gone = await waitFor(known(false), treeReader(unsavedGone, reads(cut(saved))), { timeoutMs: 100, intervalMs: 50, ...clock() });
    expect(gone).toMatchObject({ met: false, outcome: "unknown", status: "unverifiable" });
    const blind = await waitFor(unknown("no look"), treeReader(savedText, reads(saved)), { timeoutMs: 100, ...clock() });
    expect(blind).toMatchObject({ met: true, outcome: "unknown", status: "unverifiable", baseline: "unknown" });
  });

  it("never runs past the session's time left", async () => {
    const look = reads(editing);
    const short = await waitFor(known(false), treeReader(savedText, look), { timeoutMs: 120_000, intervalMs: 100, remainingMs: 150, ...clock() });
    expect(short).toMatchObject({ outcome: "failed", elapsedMs: 150 });
    const none = await waitFor(known(false), treeReader(savedText, look), { timeoutMs: 1_000, remainingMs: 0, ...clock() });
    expect(none).toMatchObject({ met: false, outcome: "unknown", polls: 0, elapsedMs: 0 });
  });

  it("refuses an unbounded wait and lets a refused read reach the caller", async () => {
    await expect(waitFor(known(false), async () => known(true), { timeoutMs: 120_001 })).rejects.toThrow(RangeError);
    const refused = async (): Promise<Evidence<boolean>> => { throw new Error("refused"); };
    await expect(waitFor(known(false), refused, { timeoutMs: 100, ...clock() })).rejects.toThrow("refused");
  });
});
