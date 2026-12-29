/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { HeldInputLedger, RELEASE_REASONS, type HeldInput } from "../src/held-input";

const shift: HeldInput = { kind: "key", key: "Shift" };
const control: HeldInput = { kind: "key", key: "Control" };
const left: HeldInput = { kind: "button", button: "left" };
const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);

function holding(session: string, ...inputs: HeldInput[]): HeldInputLedger {
  const ledger = new HeldInputLedger();
  for (const input of inputs) expect(ledger.press(session, input)).toEqual({ ok: true });
  return ledger;
}

describe("held-input ledger", () => {
  it("releases exactly what the session holds, last pressed first, for every way a session ends", () => {
    for (const reason of RELEASE_REASONS) {
      const ledger = holding("a", shift, left);
      expect(ledger.releaseAll("a", reason)).toEqual({ session: "a", reason, release: [left, shift], skipped: [] });
      expect(ledger.heldBy("a")).toEqual([]);
      expect(ledger.holder()).toBeUndefined();
    }
  });

  it("stops in the middle of a Shift+click and brings Shift back up", () => {
    const ledger = holding("a", shift);
    expect(ledger.checkDispatch("a", "click")).toEqual({ ok: true });
    const plans = ledger.stopKey();
    expect(plans).toEqual([{ session: "a", reason: "stop", release: [shift], skipped: [] }]);
    expect(ledger.heldBy("a")).toEqual([]);
  });

  it("refuses another session's input while one session holds a key or button", () => {
    const ledger = holding("a", left);
    for (const kind of ["press", "click", "move", "scroll", "type", "chord"] as const) {
      expect(code(ledger.checkDispatch("b", kind))).toBe("input_held");
    }
    expect(code(ledger.press("b", shift))).toBe("input_held");
    expect(ledger.heldBy("b")).toEqual([]);
    ledger.release("a", left);
    expect(ledger.checkDispatch("b", "type")).toEqual({ ok: true });
  });

  it("refuses the session's own typing and chords while it holds a key, but not a click", () => {
    const ledger = holding("a", control);
    expect(code(ledger.checkDispatch("a", "type"))).toBe("input_held");
    expect(code(ledger.checkDispatch("a", "chord"))).toBe("input_held");
    expect(ledger.checkDispatch("a", "click")).toEqual({ ok: true });
    expect(ledger.press("a", shift)).toEqual({ ok: true });
    ledger.releaseAll("a", "session_end");
    expect(ledger.checkDispatch("a", "type")).toEqual({ ok: true });
  });

  it("lets a session type while it only holds a mouse button", () => {
    expect(holding("a", left).checkDispatch("a", "type")).toEqual({ ok: true });
  });

  it("makes a double release harmless: the second sends nothing", () => {
    const ledger = holding("a", shift);
    expect(ledger.release("a", shift)).toEqual({ ok: true, send: true });
    expect(ledger.release("a", shift)).toEqual({ ok: true, send: false });
    expect(ledger.release("a", left)).toEqual({ ok: true, send: false });
    expect(ledger.releaseAll("a", "stop").release).toEqual([]);
    expect(ledger.stopKey()).toEqual([]);
  });

  it("never lets one session release another's held input", () => {
    const ledger = holding("a", shift);
    expect(ledger.release("b", shift)).toEqual({ ok: true, send: false });
    expect(ledger.releaseAll("b", "stop").release).toEqual([]);
    expect(ledger.heldBy("a")).toEqual([shift]);
  });

  it("skips anything the person is now holding themselves", () => {
    const ledger = holding("a", shift, left);
    const plan = ledger.releaseAll("a", "takeover", (input) => input.kind === "button");
    expect(plan.release).toEqual([shift]);
    expect(plan.skipped).toEqual([left]);
    expect(ledger.heldBy("a")).toEqual([]);
  });

  it("counts a key pressed twice once, so one release frees it", () => {
    const ledger = holding("a", shift, shift);
    expect(ledger.heldBy("a")).toEqual([shift]);
    expect(ledger.release("a", shift)).toEqual({ ok: true, send: true });
    expect(ledger.holder()).toBeUndefined();
  });

  it("refuses every action with person_in_control after the stop key, until the person resumes", () => {
    const ledger = holding("a", shift);
    ledger.stopKey();
    expect(ledger.inControlOfPerson).toBe(true);
    for (const session of ["a", "b"]) {
      for (const kind of ["press", "click", "move", "scroll", "type", "chord"] as const) {
        expect(code(ledger.checkDispatch(session, kind))).toBe("person_in_control");
      }
      expect(code(ledger.press(session, left))).toBe("person_in_control");
    }
    expect(ledger.holder()).toBeUndefined();
    ledger.resume();
    expect(ledger.inControlOfPerson).toBe(false);
    expect(ledger.checkDispatch("a", "click")).toEqual({ ok: true });
  });

  it("refuses anything that is not a key or a mouse button, and records nothing", () => {
    const ledger = new HeldInputLedger();
    for (const input of [null, undefined, "Shift", { kind: "key" }, { kind: "key", key: "" }, { kind: "key", key: "x".repeat(33) },
      { kind: "button", button: "back" }, { kind: "key", key: "Shift", text: "a" }, { kind: "touch" }]) {
      expect(code(ledger.press("a", input))).toBe("unknown_action");
      expect(code(ledger.release("a", input))).toBe("unknown_action");
    }
    expect(ledger.holder()).toBeUndefined();
  });

  it("caps how much one session can hold", () => {
    const ledger = new HeldInputLedger();
    for (let i = 0; i < 8; i += 1) expect(ledger.press("a", { kind: "key", key: `F${i + 1}` })).toEqual({ ok: true });
    expect(code(ledger.press("a", { kind: "key", key: "F9" }))).toBe("input_held");
    expect(ledger.press("a", { kind: "key", key: "F1" })).toEqual({ ok: true });
    expect(ledger.releaseAll("a", "limit").release).toHaveLength(8);
  });
});
