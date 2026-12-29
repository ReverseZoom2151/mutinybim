/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import {
  afterAction, checkBeforeAction, DEFAULT_LOOP_THRESHOLDS, loopTraceRecord, normaliseScreenText, screenSignature, settle, startLoopGuard,
  type GuardAction, type LoopState, type ScreenSignature, type SettleOutcome,
} from "../src/loop-guard";
import { sha384 } from "../src/trace";

const pixels = (label: string) => sha384(`png:${label}`);
const screen = (text: string, image = "same") => screenSignature(text, pixels(image));

function start(first: ScreenSignature, thresholds?: unknown): LoopState {
  const made = startLoopGuard(first, thresholds);
  if (!made.ok) throw new Error(made.reason);
  return made.state;
}

/** Runs one step through the guard, the way agent mode will: check, act, settle, record. */
function step(state: LoopState, before: ScreenSignature, action: GuardAction, after: ScreenSignature, settled?: SettleOutcome) {
  const pre = checkBeforeAction(state, before, action);
  if (pre.effect !== "continue") return { state, decision: pre };
  return afterAction(state, { before, action, after, settle: settled ?? (after.key === before.key ? "no_change" : "changed") });
}

describe("screen signature", () => {
  it("masks clock times so a ticking clock is not a change", () => {
    expect(screen("Sheet A-101 saved at 10:41").key).toBe(screen("Sheet A-101 saved at 10:42").key);
    expect(screen("Updated 9:05 pm").key).toBe(screen("Updated 11:59 AM").key);
    expect(screen("Run 2026-12-30T12:34:56.789Z").key).toBe(screen("Run 2026-12-30T12:35:01.002Z").key);
    expect(screen("elapsed 0:00:09").key).toBe(screen("elapsed 0:00:10").key);
  });

  it("keeps page numbers, counts and drawing scales", () => {
    expect(screen("Page 3 of 10").key).not.toBe(screen("Page 4 of 10").key);
    expect(screen("12 items").key).not.toBe(screen("13 items").key);
    expect(screen("Scale 1:50").key).not.toBe(screen("Scale 1:20").key);
    expect(normaliseScreenText("  Scale   1:100\n\n at 08:15 ")).toBe("Scale 1:100 at <time>");
  });

  it("counts a canvas-only change, with no tree change, as a change", () => {
    const a = screen("Viewport", "canvas-1");
    const b = screen("Viewport", "canvas-2");
    expect(a.textSha384).toBe(b.textSha384);
    expect(a.key).not.toBe(b.key);
  });

  it("refuses a screenshot digest that is not sha384 hex", () => {
    expect(() => screenSignature("x", "abc")).toThrow("sha384");
  });
});

describe("thresholds", () => {
  it("are fixed when the session starts, and out-of-range or unknown values are refused", () => {
    const state = start(screen("A"));
    expect(state.thresholds).toEqual(DEFAULT_LOOP_THRESHOLDS);
    expect(Object.isFrozen(state.thresholds)).toBe(true);
    expect(startLoopGuard(screen("A"), { ...DEFAULT_LOOP_THRESHOLDS, maxSameClick: 99 }).ok).toBe(false);
    expect(startLoopGuard(screen("A"), { ...DEFAULT_LOOP_THRESHOLDS, stuckAfter: 1 }).ok).toBe(false);
    expect(startLoopGuard(screen("A"), { ...DEFAULT_LOOP_THRESHOLDS, extra: 1 }).ok).toBe(false);
    expect(startLoopGuard(screen("A"), "lots").ok).toBe(false);
  });
});

describe("stuck", () => {
  it("a scroll at the end of a list: no change once, stuck the second time, with the other direction suggested once", () => {
    const end = screen("List: item 48, item 49, item 50");
    const down: GuardAction = { name: "scroll", direction: "down" };
    let state = start(end);
    const first = step(state, end, down, end);
    expect(first.decision.code).toBe("no_change");
    expect(first.decision.effect).toBe("continue");
    state = first.state;
    const second = step(state, end, down, end);
    expect(second.decision).toMatchObject({ code: "stuck", effect: "stop_step", suggest: { name: "scroll", direction: "up" } });
    state = second.state;
    const third = step(state, end, down, end);
    expect(third.decision.code).toBe("stuck");
    expect(third.decision.suggest).toBeUndefined();
  });

  it("a dead button clicked twice is stuck, and the third identical click is refused", () => {
    const form = screen("Form: Save button");
    const save: GuardAction = { name: "click", target: "12" };
    let state = start(form);
    state = step(state, form, save, form).state;
    const second = step(state, form, save, form);
    expect(second.decision.code).toBe("stuck");
    const third = checkBeforeAction(second.state, form, save);
    expect(third).toMatchObject({ code: "repeat_limit", effect: "refuse" });
  });

  it("reports an unreadable or unsettled look as no change, never as success", () => {
    const a = screen("A");
    const state = start(a);
    const unread = afterAction(state, { before: a, action: { name: "key", target: "Enter" }, after: screen("B"), settle: "unknown" });
    expect(unread.decision.code).toBe("no_change");
    expect(unread.decision.reason).toMatch(/could not be read/);
  });

  it("a different action in between starts the count again", () => {
    const a = screen("A");
    let state = start(a);
    state = step(state, a, { name: "key", target: "Tab" }, a).state;
    const other = step(state, a, { name: "key", target: "Enter" }, a);
    expect(other.decision.code).toBe("no_change");
  });
});

describe("repeat limit", () => {
  it("allows the same index on a different screen", () => {
    const one = screen("Step 1 of 3: Next");
    const two = screen("Step 2 of 3: Next");
    const three = screen("Step 3 of 3: Finish");
    const next: GuardAction = { name: "click", target: "4" };
    let state = start(one);
    state = step(state, one, next, two).state;
    const onTwo = step(state, two, next, three);
    expect(onTwo.decision.code).toBe("ok");
    expect(checkBeforeAction(onTwo.state, three, next).code).toBe("ok");
  });

  it("refuses the third identical click on one screen even when the first two changed something", () => {
    const list = screen("Toggle: off");
    const on = screen("Toggle: on");
    const toggle: GuardAction = { name: "click", target: "7" };
    let state = start(list, { ...DEFAULT_LOOP_THRESHOLDS, circleAfter: 10 });
    state = step(state, list, toggle, on).state;
    state = step(state, on, toggle, list).state;
    state = step(state, list, toggle, on).state;
    expect(checkBeforeAction(state, on, toggle).code).toBe("ok");
    state = step(state, on, toggle, list).state;
    expect(checkBeforeAction(state, list, toggle).code).toBe("repeat_limit");
  });
});

describe("circling", () => {
  it("ends an A-B-A-B-A cycle with circling and hands back", () => {
    const a = screen("Screen A");
    const b = screen("Screen B");
    const go: GuardAction = { name: "key", target: "Tab" };
    let state = start(a);
    const codes: string[] = [];
    for (const [from, to] of [[a, b], [b, a], [a, b], [b, a]] as const) {
      const result = step(state, from, go, to);
      codes.push(result.decision.code);
      state = result.state;
    }
    expect(codes).toEqual(["ok", "ok", "ok", "circling"]);
    expect(state.ended).toBe(true);
    expect(checkBeforeAction(state, a, go)).toMatchObject({ code: "circling", effect: "end_run" });
  });

  it("does not end a run that keeps reaching new screens between returns", () => {
    const menu = screen("Menu");
    const pages = ["One", "Two", "Three", "Four"].map((name) => screen(`Page ${name}`));
    let state = start(menu);
    for (const page of pages) {
      state = step(state, menu, { name: "click", target: page.key.slice(0, 6) }, page).state;
      const back = step(state, page, { name: "key", target: "Escape" }, menu);
      expect(back.decision.code).toBe("ok");
      state = back.state;
    }
    expect(state.ended).toBe(false);
  });

  it("does not treat a clock-only change as a new or returned screen", () => {
    const at1 = screen("Dashboard 10:41");
    const at2 = screen("Dashboard 10:42");
    const state = start(at1);
    const result = step(state, at1, { name: "wait" }, at2);
    expect(result.decision.code).toBe("no_change");
    expect(result.state.returnRun).toBe(0);
  });
});

describe("trace record", () => {
  it("carries the code, effect and reason", () => {
    const record = loopTraceRecord({ code: "stuck", effect: "stop_step", reason: "the same action changed nothing 2 times in a row" }, 4);
    expect(record).toEqual({ kind: "loop_guard", step: 4, code: "stuck", effect: "stop_step", reason: "the same action changed nothing 2 times in a row" });
  });
});

describe("settle wait", () => {
  function fakeClock() {
    let t = 0;
    return { now: () => t, sleep: async (ms: number) => void (t += ms) };
  }

  it("waits for a change to hold", async () => {
    const before = screen("Loading");
    const sequence = [before, screen("Half"), screen("Done"), screen("Done"), screen("Done"), screen("Done"), screen("Done")];
    let i = 0;
    const clock = fakeClock();
    const result = await settle({ before, look: async () => sequence[Math.min(i++, sequence.length - 1)] ?? null, ...clock, pollMs: 100, holdMs: 300, timeoutMs: 3_000 });
    expect(result.outcome).toBe("changed");
    expect(result.screen.key).toBe(screen("Done").key);
    expect(result.waitedMs).toBe(500);
  });

  it("reports no change at the timeout, not success", async () => {
    const before = screen("Same");
    const clock = fakeClock();
    const result = await settle({ before, look: async () => screen("Same"), ...clock, timeoutMs: 1_000 });
    expect(result.outcome).toBe("no_change");
    expect(result.waitedMs).toBe(1_000);
  });

  it("a ticking clock alone is no change", async () => {
    const before = screen("Clock 10:41:00");
    let s = 0;
    const clock = fakeClock();
    const result = await settle({ before, look: async () => screen(`Clock 10:41:${String(++s).padStart(2, "0")}`), ...clock, timeoutMs: 500 });
    expect(result.outcome).toBe("no_change");
  });

  it("says when the screen kept changing, and when it could not be read", async () => {
    const before = screen("Start");
    let n = 0;
    const clock = fakeClock();
    const moving = await settle({ before, look: async () => screen(`Frame ${n++}`), ...clock, timeoutMs: 500 });
    expect(moving.outcome).toBe("still_changing");
    const broken = await settle({ before, look: async () => { throw new Error("gone"); }, ...fakeClock(), timeoutMs: 500 });
    expect(broken.outcome).toBe("unknown");
    expect(broken.screen).toBe(before);
  });
});
