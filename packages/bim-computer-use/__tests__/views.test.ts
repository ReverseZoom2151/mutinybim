/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { refuse } from "../src/refusal";
import { parseTargetRef, viewOfRequest, ViewStore, type Checked, type ViewId } from "../src/views";

const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);
const accept = (): Checked<string> => ({ ok: true, value: "click" });

function look(store: ViewStore, target = "page:A"): ViewId {
  const made = store.look(target);
  if (!made.ok) throw new Error(made.code);
  return made.view;
}

describe("a view is spent only on send (#3505)", () => {
  it("a refused request leaves the view usable and sends nothing", () => {
    const store = new ViewStore();
    const view = look(store);
    const checked: string[] = [];
    const typo = store.begin(view, (target) => {
      checked.push(target);
      return refuse("unknown_action", "no such verb");
    });
    expect(code(typo)).toBe("unknown_action");
    expect(checked).toEqual(["page:A"]);
    const retry = store.begin(view, accept);
    expect(retry.ok && retry.ticket).toEqual({ target: "page:A", counter: 1, value: "click" });
  });

  it("two requests on one view: the first wins, the second is stale", () => {
    const store = new ViewStore();
    const view = look(store);
    const first = store.begin(view, accept);
    if (!first.ok) throw new Error(first.code);
    expect(code(store.begin(view, accept))).toBe("target_busy");
    const next = store.finish(first.ticket);
    expect(next.ok).toBe(true);
    expect(code(store.begin(view, accept))).toBe("capture_stale");
  });

  it("the check is not run on a stale, busy or unknown view", () => {
    const store = new ViewStore();
    const view = look(store);
    let calls = 0;
    const counted = (): Checked<string> => (calls += 1, { ok: true, value: "x" });
    const first = store.begin(view, counted);
    expect(calls).toBe(1);
    expect(code(store.begin(view, counted))).toBe("target_busy");
    if (first.ok) store.finish(first.ticket);
    expect(code(store.begin(view, counted))).toBe("capture_stale");
    expect(code(store.begin("view_0000000000000000_00000001", counted))).toBe("capture_not_found");
    expect(calls).toBe(1);
  });

  it("the counter rises before input, so a send that never finished leaves the old view stale", () => {
    const store = new ViewStore();
    const view = look(store);
    const admitted = store.begin(view, accept);
    expect(admitted.ok && admitted.ticket.counter).toBe(1);
    // The driver crashed mid-send and never called finish: nothing on the target can run.
    expect(code(store.begin(view, accept))).toBe("target_busy");
    expect(code(store.look("page:A"))).toBe("target_busy");
  });

  it("finish returns the next view, which is current, and can be called once", () => {
    const store = new ViewStore();
    const first = store.begin(look(store), accept);
    if (!first.ok) throw new Error(first.code);
    const next = store.finish(first.ticket);
    if (!next.ok) throw new Error(next.code);
    expect(code(store.finish(first.ticket))).toBe("capture_stale");
    const second = store.begin(next.view, accept);
    expect(second.ok && second.ticket.counter).toBe(2);
  });

  it("targets are independent: a send on one page leaves another page's view current", () => {
    const store = new ViewStore();
    const a = look(store, "page:A");
    const b = look(store, "process:41:1700000000");
    expect(store.begin(a, accept).ok).toBe(true);
    expect(store.begin(b, accept).ok).toBe(true);
  });

  it("two looks between sends are both current until one is spent", () => {
    const store = new ViewStore();
    const older = look(store);
    const newer = look(store);
    expect(older).not.toBe(newer);
    const sent = store.begin(newer, accept);
    if (!sent.ok) throw new Error(sent.code);
    store.finish(sent.ticket);
    expect(code(store.begin(older, accept))).toBe("capture_stale");
  });

  it("an old view is expired, not current", () => {
    let now = 0;
    const store = new ViewStore({ ttlMillis: 1_000, now: () => now });
    const view = look(store);
    now = 1_000;
    expect(code(store.begin(view, accept))).toBe("capture_expired");
  });

  it("refuses a missing or malformed view id, and a look without a target", () => {
    const store = new ViewStore();
    for (const bad of [undefined, null, 3, "", "cap_0000000000000000_00000001", "view_x_1", { view: "view" }]) {
      expect(code(store.begin(bad, accept))).toBe("view_required");
    }
    expect(code(store.look(""))).toBe("bad_target_ref");
  });

  it("ids from another store are unknown", () => {
    const view = look(new ViewStore());
    expect(code(new ViewStore().begin(view, accept))).toBe("capture_not_found");
  });
});

describe("target refs and the view id rule (#3505)", () => {
  const view = look(new ViewStore());

  it("reads <view id>:<n>", () => {
    expect(parseTargetRef(`${view}:12`)).toEqual({ ok: true, ref: { view, index: 12 } });
  });

  it("refuses a bare number or a ref without its view", () => {
    for (const bad of [3, "3", ":3", `${view}`, `${view}:0`, `${view}:-1`, `${view}:1.5`, `${view}:03`, `x${view}:1`, `${view}:1 `, null]) {
      expect(code(parseTargetRef(bad))).toBe("bad_target_ref");
    }
  });

  it("refuses a pixel action without a view id, never running it on raw coordinates", () => {
    expect(code(viewOfRequest({ action: "click", x: 10, y: 20 }))).toBe("view_required");
    expect(code(viewOfRequest({ action: "click", x: 10, y: 20, view: "latest" }))).toBe("view_required");
    expect(code(viewOfRequest(null))).toBe("view_required");
    expect(viewOfRequest({ action: "click", x: 10, y: 20, view })).toEqual({ ok: true, view, ref: null });
  });

  it("takes a ref action's view from its target, and refuses a target from another view", () => {
    expect(viewOfRequest({ action: "click", target: `${view}:2` })).toEqual({ ok: true, view, ref: { view, index: 2 } });
    expect(code(viewOfRequest({ action: "click", target: 2 }))).toBe("bad_target_ref");
    const other = look(new ViewStore());
    expect(code(viewOfRequest({ action: "click", view: other, target: `${view}:2` }))).toBe("bad_target_ref");
  });
});
