/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import {
  batchStop, checkChange, checkNext, DELIVERIES, deliveryForEffect, disposition, dispositionForRefusal, dispositionSchema, fitWithNotice,
  missingText, NOTHING_SENT, recoveryFor, retryFor, stepDone, stepLost, stepRefused, traceFields, unconfirmedNotice, verdictFor,
  type Delivery, type StepResult,
} from "../src/disposition";
import { absent, known, unknown } from "../src/evidence";
import { ACTIONS, checkAction, createPolicy } from "../src/policy";
import { refuse } from "../src/refusal";

const look = (): StepResult => stepDone("look", null, absent());
const clickSave = (verified = unknown<boolean>("no read-back")) => stepDone("click", "cap_1#12", verified);
const code = (decision: { ok: boolean; code?: string }) => (decision.ok ? "ok" : decision.code);

describe("disposition", () => {
  it("derives retry from delivery in one place: only not_delivered is safe", () => {
    const expected: Record<Delivery, string> = {
      not_delivered: "safe", uncertain: "unsafe", delivered_unverified: "unsafe", delivered_verified: "unsafe", unknown: "unsafe",
    };
    for (const delivery of DELIVERIES) {
      expect(retryFor(delivery)).toBe(expected[delivery]);
      expect(disposition(delivery)).toEqual({ delivery, retry: expected[delivery] });
    }
    expect(Object.isFrozen(NOTHING_SENT)).toBe(true);
  });

  it("refuses retry: safe with any delivery but not_delivered when read back", () => {
    expect(dispositionSchema.safeParse({ delivery: "not_delivered", retry: "safe" }).success).toBe(true);
    for (const delivery of DELIVERIES.filter((value) => value !== "not_delivered")) {
      expect(dispositionSchema.safeParse({ delivery, retry: "safe" }).success).toBe(false);
      expect(dispositionSchema.safeParse({ delivery, retry: "unsafe" }).success).toBe(true);
    }
    // Hand-set the other way round, misspelt or from a newer writer: never read as safe.
    expect(dispositionSchema.safeParse({ delivery: "not_delivered", retry: "unsafe" }).success).toBe(false);
    expect(dispositionSchema.safeParse({ delivery: "not_delivered", retry: "maybe" }).success).toBe(false);
    expect(dispositionSchema.safeParse({ delivery: "sent_twice", retry: "safe" }).success).toBe(false);
    expect(dispositionSchema.parse({ delivery: "sent_twice", retry: "unsafe" })).toEqual({ delivery: "unknown", retry: "unsafe" });
    expect(dispositionSchema.safeParse({ retry: "safe" }).success).toBe(false);
  });

  it("maps each refusal effect, so a send that reported failure is never safe", () => {
    expect(deliveryForEffect("nothing_sent")).toBe("not_delivered");
    expect(deliveryForEffect("sent_and_failed")).toBe("uncertain");
    expect(deliveryForEffect("sent_may_have_worked")).toBe("delivered_unverified");
    expect(deliveryForEffect("something_new" as never)).toBe("unknown");
    expect(dispositionForRefusal(refuse("navigation_error", "x", "sent_and_failed")).retry).toBe("unsafe");
  });

  it("calls input verified only when a read-back said yes, and a lost reply uncertain", () => {
    expect(clickSave(known(true)).disposition.delivery).toBe("delivered_verified");
    expect(clickSave(known(false)).disposition.delivery).toBe("delivered_unverified");
    expect(clickSave(absent()).disposition.delivery).toBe("delivered_unverified");
    expect(clickSave().disposition.delivery).toBe("delivered_unverified");
    expect(stepLost("click", "cap_1#12", "timeout").disposition).toEqual({ delivery: "uncertain", retry: "unsafe" });
    expect(stepLost("look", null, "lost_reply").disposition).toEqual(NOTHING_SENT);
    expect(stepDone("hover", "cap_1#3", known(true)).disposition.delivery).toBe("delivered_verified");
    expect(look().disposition).toEqual(NOTHING_SENT);
  });

  it("in slice 1 every input verb is refused before sending, so every result is retry: safe", () => {
    const made = createPolicy({ mode: "read-only", allowedHosts: ["127.0.0.1:3197"], limits: { maxSteps: 5, maxMillis: 60_000 } });
    if (!made.ok) throw new Error(made.code);
    for (const action of ACTIONS) {
      const decision = checkAction(made.policy, { steps: 0, startedAt: 0, now: 1 }, { action, pageHost: known("127.0.0.1:3197") });
      const result = decision.ok ? stepDone(action, null, absent()) : stepRefused(action, "cap_1#2", decision);
      expect(result.disposition.retry).toBe("safe");
      if (!decision.ok) expect([verdictFor(result), recoveryFor(result)]).toEqual([{ verdict: "stop", reason: "policy" }, "ask_person"]);
    }
  });
});

describe("host verdict", () => {
  it("is done only for a look or a confirmed input", () => {
    expect(verdictFor(look())).toEqual({ verdict: "done", reason: "no_input" });
    expect(verdictFor(clickSave(known(true)))).toEqual({ verdict: "done", reason: "confirmed" });
  });

  it("asks for a fresh look after a timeout, a lost reply, an unverifiable effect, nothing typed or a stale target", () => {
    expect(verdictFor(stepLost("click", "cap_1#12", "timeout"))).toEqual({ verdict: "look_again", reason: "timeout" });
    expect(verdictFor(stepLost("click", "cap_1#12", "lost_reply"))).toEqual({ verdict: "look_again", reason: "lost_reply" });
    expect(verdictFor(clickSave())).toEqual({ verdict: "look_again", reason: "unverified" });
    expect(verdictFor(stepDone("type", "cap_1#4", known(true), { requested: 5, confirmed: known(0) }))).toEqual({ verdict: "look_again", reason: "nothing_typed" });
    expect(verdictFor(stepDone("type", "cap_1#4", known(true), { requested: 5, confirmed: known(3) }))).toEqual({ verdict: "look_again", reason: "partly_typed" });
    expect(verdictFor(stepDone("type", "cap_1#4", known(true), { requested: 5, confirmed: unknown("no read-back") })).verdict).toBe("look_again");
    expect(verdictFor(stepDone("type", "cap_1#4", known(true), { requested: 5, confirmed: known(5) }))).toEqual({ verdict: "done", reason: "confirmed" });
    const stale = stepRefused("click", "cap_1#12", refuse("capture_stale", "the page changed"));
    expect(verdictFor(stale)).toEqual({ verdict: "look_again", reason: "stale_target" });
    expect(recoveryFor(stale)).toBe("look_then_retry");
    expect(verdictFor(stepRefused("click", "cap_1#12", refuse("navigation_error", "x", "sent_may_have_worked")))).toEqual({ verdict: "look_again", reason: "unverified" });
  });

  it("stops on a policy refusal, a limit or anything else refused before sending", () => {
    expect(verdictFor(stepRefused("click", null, refuse("host_not_allowed", "x")))).toEqual({ verdict: "stop", reason: "policy" });
    expect(verdictFor(stepRefused("look", null, refuse("step_limit", "x")))).toEqual({ verdict: "stop", reason: "limit" });
    expect(verdictFor(stepRefused("look", null, refuse("evidence_unknown", "x")))).toEqual({ verdict: "stop", reason: "refused" });
  });

  it("gives a recovery hint only when retry is safe, and a policy refusal only ever 'ask the person'", () => {
    for (const unsafe of [clickSave(), stepLost("type", "cap_1#4", "timeout"), stepRefused("click", null, refuse("navigation_error", "x", "sent_and_failed"))]) {
      expect(unsafe.disposition.retry).toBe("unsafe");
      expect(recoveryFor(unsafe)).toBeNull();
    }
    expect(recoveryFor(stepRefused("click", null, refuse("mode_forbids_action", "x")))).toBe("ask_person");
    expect(recoveryFor(look())).toBeNull();
  });

  it("puts the verdict and its reason in the trace fields, without typed text", () => {
    expect(traceFields(stepDone("type", "cap_1#4", known(true), { requested: 5, confirmed: known(3) }))).toEqual({
      action: "type", target: "cap_1#4", outcome: "ok", code: null, delivery: "delivered_verified", retry: "unsafe",
      verdict: "look_again", verdictReason: "partly_typed", typedRequested: 5, typedConfirmed: 3,
    });
  });
});

describe("loop rules", () => {
  it("refuses a second click after delivered_unverified until a fresh look", () => {
    const history = [look(), clickSave()];
    expect(clickSave().disposition.delivery).toBe("delivered_unverified");
    expect(code(checkNext(history, { action: "click", target: "cap_1#12" }))).toBe("look_first");
    expect(code(checkNext(history, { action: "type", target: "cap_1#4" }))).toBe("look_first");
    expect(code(checkNext(history, { action: "look", target: null }))).toBe("ok");
    expect(code(checkNext([...history, look()], { action: "click", target: "cap_2#12" }))).toBe("ok");
    // A look that timed out is not a fresh look.
    expect(code(checkNext([...history, stepLost("look", null, "timeout")], { action: "click", target: "cap_2#12" }))).toBe("look_first");
  });

  it("refuses the same verb on the same target with no look between, even after a confirmed click", () => {
    const history = [look(), clickSave(known(true))];
    expect(code(checkNext(history, { action: "click", target: "cap_1#12" }))).toBe("repeat_without_look");
    expect(code(checkNext(history, { action: "click", target: "cap_1#13" }))).toBe("ok");
    expect(code(checkNext([...history, look()], { action: "click", target: "cap_1#12" }))).toBe("ok");
  });

  it("treats a verb it does not know as input", () => {
    expect(code(checkNext([look(), clickSave()], { action: "drag", target: null }))).toBe("look_first");
    expect(code(checkNext([look(), clickSave()], { action: 7, target: null }))).toBe("look_first");
  });

  it("hands a policy refusal to the person: no further steps and no mode change", () => {
    const history = [look(), stepRefused("click", "cap_1#12", refuse("mode_forbids_action", "click is not allowed in read-only mode"))];
    expect(code(checkNext(history, { action: "look", target: null }))).toBe("needs_person");
    expect(code(checkNext(history, { action: "click", target: "cap_1#12" }))).toBe("needs_person");
    for (const change of ["mode", "scope", "delivery_method"] as const) {
      const refusal = checkChange(history, change);
      expect(refusal.code).toBe("needs_person");
      expect(refusal.detail).toMatch(/policy refusal goes to the person/);
    }
    expect(checkChange([look()], "mode").detail).toMatch(/fixed when the run starts/);
  });

  it("stops a batch at the first look_again or stop", () => {
    expect(batchStop([look(), clickSave(known(true)), look()])).toBeNull();
    expect(batchStop([look(), clickSave(), clickSave(known(true))])).toEqual({ at: 1, verdict: { verdict: "look_again", reason: "unverified" } });
    expect(batchStop([stepRefused("click", null, refuse("method_not_allowed", "x")), look()])?.at).toBe(0);
  });

  it("types only the missing part after a fresh read, never the whole text again", () => {
    expect(missingText({ before: "", intended: "Level 2", now: known("Lev") })).toEqual(known("el 2"));
    expect(missingText({ before: "A-", intended: "101", now: known("A-101") })).toEqual(known(""));
    expect(missingText({ before: "", intended: "Level 2", now: known("") })).toEqual(known("Level 2"));
    expect(missingText({ before: "", intended: "Level 2", now: known("Levvel") }).state).toBe("unknown");
    expect(missingText({ before: "A-", intended: "101", now: known("B-1") }).state).toBe("unknown");
    expect(missingText({ before: "", intended: "x", now: unknown("read failed") }).state).toBe("unknown");
    expect(missingText({ before: "", intended: "x", now: absent() }).state).toBe("unknown");
  });
});

describe("unconfirmed notice", () => {
  it("merges unconfirmed input into one notice with five examples and a count", () => {
    const turn = [look(), ...Array.from({ length: 7 }, (_, i) => stepDone("click", `cap_1#${i}`, unknown("no read-back"))), clickSave(known(true))];
    expect(unconfirmedNotice(turn)).toBe(
      "Sent but not confirmed: click on cap_1#0, click on cap_1#1, click on cap_1#2, click on cap_1#3, click on cap_1#4, and 2 more. Look before retrying.",
    );
    expect(unconfirmedNotice([look(), clickSave(known(true))])).toBeNull();
    expect(unconfirmedNotice([stepRefused("click", null, refuse("mode_forbids_action", "x"))])).toBeNull();
  });

  it("never echoes typed text or screen text", () => {
    const notice = unconfirmedNotice([stepLost("type", "Password: hunter2 <b>", "timeout"), stepLost("key", null, "lost_reply")]);
    expect(notice).toBe("Sent but not confirmed: type on a control, key. Look before retrying.");
  });

  it("is kept whole when the turn's text is cut to fit", () => {
    const notice = unconfirmedNotice([clickSave()])!;
    const text = "x".repeat(5_000);
    const out = fitWithNotice(text, notice, 200);
    expect(out.length).toBeLessThanOrEqual(200);
    expect(out.startsWith(notice)).toBe(true);
    expect(fitWithNotice(text, notice, 10)).toBe(notice);
    expect(fitWithNotice("short", notice, 500)).toBe(`${notice}\n\nshort`);
    expect(fitWithNotice(text, null, 50)).toHaveLength(50);
  });
});
