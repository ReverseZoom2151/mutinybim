/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// Hostile model replies for the screen-action gate (#3512). Every one is refused before the driver is called.

import { type CaptureId } from "../src/capture";
import { known, unknown } from "../src/evidence";
import { ACTIONS, createPolicy, type Policy } from "../src/policy";
import { REFUSAL_CODES } from "../src/refusal";
import { admitScreenAction, gateReply, runScreenAction, ScreenOffers, VERB_TABLE, type DriverCall } from "../src/screen-action";

const CAPTURE_1 = "cap_test_00000001" as CaptureId;
const CAPTURE_2 = "cap_test_00000002" as CaptureId;

function readOnlyPolicy(): Policy {
  const made = createPolicy({ mode: "read-only", allowedHosts: ["127.0.0.1:3197"], limits: { maxSteps: 5, maxMillis: 60_000 } });
  if (!made.ok) throw new Error(made.code);
  return made.policy;
}

/** A look with a button that offers only click and read, and a field that offers type, key and read. */
function lookedOnce() {
  const offers = new ScreenOffers();
  const [button, field] = offers.offer(CAPTURE_1, [
    { node: "ax-12", actions: ["click", "read"] },
    { node: "ax-40", actions: ["type", "key", "read"] },
  ]);
  return { offers, button: button!, field: field! };
}

const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);

describe("screen-action verb table", () => {
  it("has exactly the policy's actions as own keys, and nothing inherited", () => {
    expect(Object.keys(VERB_TABLE).sort()).toEqual([...ACTIONS].sort());
    expect(Object.getPrototypeOf(VERB_TABLE)).toBeNull();
    expect(Object.isFrozen(VERB_TABLE)).toBe(true);
  });

  it("uses refusal codes the package declares", () => {
    for (const name of ["bad_reply", "unknown_verb", "bad_value", "value_starts_option", "ref_not_offered", "ref_from_earlier_look", "verb_not_offered"]) {
      expect(REFUSAL_CODES).toContain(name);
    }
  });
});

describe("gateReply", () => {
  it("builds the driver call from the look's own element, not the model's text", () => {
    const { offers, button, field } = lookedOnce();
    expect(gateReply(offers, { verb: "click", target: button })).toEqual({ ok: true, action: "click", call: { verb: "click", node: "ax-12", captureId: CAPTURE_1 } });
    expect(gateReply(offers, { verb: "type", target: field, value: "Level 2" })).toEqual({
      ok: true, action: "type", call: { verb: "type", node: "ax-40", captureId: CAPTURE_1, text: "Level 2" },
    });
    expect(gateReply(offers, { verb: "key", target: field, value: "Enter" })).toMatchObject({ ok: true, call: { key: "Enter" } });
    expect(gateReply(offers, { verb: "look" })).toEqual({ ok: true, action: "look", call: { verb: "look" } });
    expect(gateReply(offers, { verb: "wait", value: 500 })).toEqual({ ok: true, action: "wait", call: { verb: "wait", millis: 500 } });
  });

  it("refuses a reply that is not one plain object with string verb and target", () => {
    const { offers, button } = lookedOnce();
    for (const reply of [null, "click", 3, [{ verb: "click", target: button }], { verb: ["click"], target: button }, { verb: "click", target: [button] },
      { verb: "click", target: 12 }, { verb: "click", target: button, extra: true }, JSON.parse(`{"verb":"click","target":"${button}","__proto__":{"x":1}}`),
      Object.assign(Object.create({ inherited: 1 }), { verb: "click", target: button })]) {
      expect(code(gateReply(offers, reply))).toBe("bad_reply");
    }
  });

  it("refuses a verb that is not in the table, including inherited key names", () => {
    const { offers, button } = lookedOnce();
    for (const verb of ["navigate", "drag", "Click", "constructor", "toString", "__proto__", "hasOwnProperty", "valueOf", ""]) {
      expect(code(gateReply(offers, { verb, target: button }))).toBe("unknown_verb");
    }
  });

  it("refuses a value of the wrong type for the verb", () => {
    const { offers, button, field } = lookedOnce();
    expect(code(gateReply(offers, { verb: "click", target: button, value: "x" }))).toBe("bad_value");
    expect(code(gateReply(offers, { verb: "type", target: field, value: 42 }))).toBe("bad_value");
    expect(code(gateReply(offers, { verb: "type", target: field, value: "" }))).toBe("bad_value");
    expect(code(gateReply(offers, { verb: "type", target: field, value: "a\u0000b" }))).toBe("bad_value");
    expect(code(gateReply(offers, { verb: "type", target: field, value: "x".repeat(2_001) }))).toBe("bad_value");
    expect(code(gateReply(offers, { verb: "key", target: field, value: "Meta+R" }))).toBe("bad_value");
    expect(code(gateReply(offers, { verb: "wait", value: 60_000 }))).toBe("bad_value");
    expect(code(gateReply(offers, { verb: "wait", value: "500" }))).toBe("bad_value");
  });

  it("refuses a value with a leading dash", () => {
    const { offers, field } = lookedOnce();
    expect(code(gateReply(offers, { verb: "type", target: field, value: "--remote-debugging-port=9222" }))).toBe("value_starts_option");
    expect(code(gateReply(offers, { verb: "key", target: field, value: "-Enter" }))).toBe("value_starts_option");
  });

  it("refuses a ref from the previous look, and one never offered", () => {
    const { offers, button } = lookedOnce();
    expect(code(gateReply(offers, { verb: "click", target: button }))).toBe("ok");
    const [again] = offers.offer(CAPTURE_2, [{ node: "ax-12", actions: ["click", "read"] }]);
    expect(code(gateReply(offers, { verb: "click", target: button }))).toBe("ref_from_earlier_look");
    expect(gateReply(offers, { verb: "click", target: again })).toMatchObject({ ok: true, call: { captureId: CAPTURE_2 } });
    for (const target of ["r2-9", "r9-1", "ax-12", "#submit", ""]) {
      expect(code(gateReply(offers, { verb: "click", target }))).toBe("ref_not_offered");
    }
    expect(code(gateReply(new ScreenOffers(), { verb: "click", target: "r1-1" }))).toBe("ref_not_offered");
  });

  it("refuses a verb the element did not offer", () => {
    const { offers, button, field } = lookedOnce();
    expect(code(gateReply(offers, { verb: "type", target: button, value: "hello" }))).toBe("verb_not_offered");
    expect(code(gateReply(offers, { verb: "scroll", target: button, value: "down" }))).toBe("verb_not_offered");
    expect(code(gateReply(offers, { verb: "click", target: field }))).toBe("verb_not_offered");
  });

  it("refuses a target on a verb that takes none, and a missing target on one that needs it", () => {
    const { offers, button } = lookedOnce();
    expect(code(gateReply(offers, { verb: "look", target: button }))).toBe("bad_reply");
    expect(code(gateReply(offers, { verb: "click" }))).toBe("bad_reply");
  });
});

describe("admitScreenAction and runScreenAction", () => {
  const context = (offers: ScreenOffers) => ({ offers, policy: readOnlyPolicy(), clock: { steps: 0, startedAt: 0, now: 1 }, pageHost: known("127.0.0.1:3197") });

  it("runs the policy after the gate: read-only allows read and refuses click", () => {
    const { offers, button } = lookedOnce();
    expect(admitScreenAction(context(offers), { verb: "read", target: button })).toMatchObject({ ok: true, action: "read" });
    expect(code(admitScreenAction(context(offers), { verb: "click", target: button }))).toBe("mode_forbids_action");
    expect(code(admitScreenAction({ ...context(offers), pageHost: unknown("read failed") }, { verb: "read", target: button }))).toBe("evidence_unknown");
  });

  it("never calls the driver for a hostile reply", async () => {
    const { offers, button, field } = lookedOnce();
    offers.offer(CAPTURE_2, [{ node: "ax-12", actions: ["click", "read"] }]);
    const driver = jest.fn(async (call: DriverCall) => call.verb);
    const hostile: unknown[] = [
      { verb: "navigate", target: "https://example.com" },
      { verb: "constructor", target: button },
      { verb: ["read"], target: button },
      { verb: "read", target: button },
      { verb: "type", target: field, value: "-rf" },
      { verb: "click", target: "r2-1" },
    ];
    for (const reply of hostile) {
      const result = await runScreenAction(context(offers), reply, driver);
      expect(result.ok).toBe(false);
    }
    expect(driver).not.toHaveBeenCalled();
    await expect(runScreenAction(context(offers), { verb: "read", target: "r2-1" }, driver)).resolves.toMatchObject({ ok: true, result: "read" });
    expect(driver).toHaveBeenCalledTimes(1);
  });
});
