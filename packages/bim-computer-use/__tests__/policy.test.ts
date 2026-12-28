/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0

import { CaptureRegistry, type CaptureFrame } from "../src/capture";
import { absent, known, saidYes, unknown } from "../src/evidence";
import { ACTIONS, checkAction, createPolicy, type Policy } from "../src/policy";

function policy(overrides: Record<string, unknown> = {}): Policy {
  const made = createPolicy({ mode: "read-only", allowedHosts: ["127.0.0.1:3197"], limits: { maxSteps: 3, maxMillis: 60_000 }, ...overrides });
  if (!made.ok) throw new Error(made.code);
  return made.policy;
}
const clock = { steps: 0, startedAt: 0, now: 1 };
const onPage = known("127.0.0.1:3197");
const code = (result: { ok: boolean; code?: string }) => (result.ok ? "ok" : result.code);

describe("read-only policy", () => {
  it("allows look and read on an allowed page", () => {
    expect(checkAction(policy(), clock, { action: "look", pageHost: onPage })).toEqual({ ok: true, action: "look" });
    expect(checkAction(policy(), clock, { action: "read", pageHost: onPage })).toEqual({ ok: true, action: "read" });
  });

  it("refuses every input action", () => {
    for (const action of ACTIONS.filter((name) => name !== "look" && name !== "read")) {
      expect(code(checkAction(policy(), clock, { action, pageHost: onPage }))).toBe("mode_forbids_action");
    }
  });

  it("refuses anything it does not recognise", () => {
    for (const action of ["Look", "eval", "shell", "", null, 3, { action: "look" }, undefined]) {
      expect(code(checkAction(policy(), clock, { action, pageHost: onPage }))).toBe("unknown_action");
    }
  });

  it("fails closed: an unknown or absent origin is a refusal, never an allow", () => {
    expect(code(checkAction(policy(), clock, { action: "look", pageHost: unknown("read failed") }))).toBe("evidence_unknown");
    expect(code(checkAction(policy(), clock, { action: "look", pageHost: absent() }))).toBe("evidence_unknown");
    expect(code(checkAction(policy(), clock, { action: "look", pageHost: known("127.0.0.1:4000") }))).toBe("host_not_allowed");
  });

  it("stops at the step and time limits", () => {
    expect(code(checkAction(policy(), { steps: 3, startedAt: 0, now: 1 }, { action: "look", pageHost: onPage }))).toBe("step_limit");
    expect(code(checkAction(policy(), { steps: 0, startedAt: 0, now: 60_000 }, { action: "look", pageHost: onPage }))).toBe("time_limit");
  });

  it("cannot be built for another mode, with unknown keys, or around a remote host", () => {
    expect(code(createPolicy({ mode: "interact", allowedHosts: ["127.0.0.1:3197"], limits: { maxSteps: 3, maxMillis: 60_000 } }))).toBe("mode_forbids_action");
    expect(code(createPolicy({ mode: "read-only", allowedHosts: ["127.0.0.1:3197"], limits: { maxSteps: 3, maxMillis: 60_000 }, approve: true }))).toBe("bad_policy");
    expect(code(createPolicy({ mode: "read-only", allowedHosts: ["example.com:443"], limits: { maxSteps: 3, maxMillis: 60_000 } }))).toBe("host_not_loopback");
  });

  it("is frozen and carries a sha384 digest", () => {
    const made = policy();
    expect(made.digest).toMatch(/^[0-9a-f]{96}$/);
    expect(Object.isFrozen(made) && Object.isFrozen(made.allowedHosts) && Object.isFrozen(made.limits)).toBe(true);
    expect(policy().digest).toBe(made.digest);
    expect(policy({ limits: { maxSteps: 4, maxMillis: 60_000 } }).digest).not.toBe(made.digest);
  });
});

describe("three-state evidence", () => {
  it("flattens only to 'said yes'", () => {
    expect(saidYes(known(true))).toBe(true);
    expect(saidYes(known(false))).toBe(false);
    expect(saidYes(absent())).toBe(false);
    expect(saidYes(unknown("timeout"))).toBe(false);
  });
});

describe("one-use capture ids", () => {
  const frame: CaptureFrame = { url: "http://127.0.0.1:3197/m/a", navigations: 1, viewport: { width: 1600, height: 1000, scale: 1 } };

  it("can be used once, on the frame they saw", () => {
    const registry = new CaptureRegistry();
    const id = registry.mint(frame, "d".repeat(96));
    expect(id).toMatch(/^cap_[0-9a-f]{16}_[0-9a-f]{8}$/);
    expect(registry.consume(id, frame)).toEqual({ ok: true, sha384: "d".repeat(96) });
    expect(code(registry.consume(id, frame))).toBe("capture_used");
    expect(code(registry.consume("cap_nope", frame))).toBe("capture_not_found");
  });

  it("are stale after a navigation or a resize", () => {
    const registry = new CaptureRegistry();
    expect(code(registry.consume(registry.mint(frame, "a"), { ...frame, navigations: 2 }))).toBe("capture_stale");
    expect(code(registry.consume(registry.mint(frame, "a"), { ...frame, viewport: { width: 1024, height: 1000, scale: 1 } }))).toBe("capture_stale");
  });

  it("expire, and a late call hears expired rather than not found", () => {
    let now = 0;
    const registry = new CaptureRegistry({ ttlMillis: 1_000, now: () => now });
    const id = registry.mint(frame, "a");
    now = 1_000;
    expect(code(registry.consume(id, frame))).toBe("capture_expired");
  });
});
