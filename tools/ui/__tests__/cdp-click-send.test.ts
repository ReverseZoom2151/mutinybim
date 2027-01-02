/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
import { createEffectSetting, dispatchOnce } from "../action-effects";
import { makeDisposition, verdictFor, type ComputerUseAction } from "../action-retry-safety";
import {
  BrowserDriverGuardError,
  createLoopbackAllowList,
  verifyTrustedOrigin,
  type TrustedOriginVerificationResult,
} from "../browser-driver-guard";
import type { CdpBrowserDriverState } from "../cdp-browser-driver";
import { cdpClickSend, type CdpClickDriver, type CdpClickPoint } from "../cdp-click-send";

const allowed = createLoopbackAllowList([3383]);
const trusted = verifyTrustedOrigin({
  trustedChannel: { source: "cdp_target_url", url: "http://127.0.0.1:3383/m/showcase-demo" },
  allowedHosts: allowed,
});
const spoofed = verifyTrustedOrigin({
  trustedChannel: { source: "page_script", origin: "http://127.0.0.1:3383" },
  allowedHosts: allowed,
});

const state = (over: Partial<CdpBrowserDriverState> = {}): CdpBrowserDriverState => ({
  activeTargetId: "t1",
  openTargetIds: ["t1"],
  currentUrl: "http://127.0.0.1:3383/m/showcase-demo",
  currentTrustedOrigin: "http://127.0.0.1:3383",
  viewGeneration: 1,
  viewStale: false,
  sessionEnded: false,
  sessionEndReason: null,
  refusalCount: 0,
  activeSessionId: "s1",
  mainFrameId: "f1",
  driverDomMutationCount: 0,
  closed: false,
  launchConfig: null,
  ...over,
});

interface FakeOptions {
  readonly state?: Partial<CdpBrowserDriverState>;
  /** Freshness answers in order; the last one repeats. */
  readonly fresh?: readonly boolean[];
  readonly origin?: () => Promise<TrustedOriginVerificationResult>;
  readonly click?: () => Promise<void>;
}

/** A fake driver that records every call in order, so a test can see what was read and what was sent. */
function fakeDriver(options: FakeOptions = {}) {
  const calls: string[] = [];
  const fresh = options.fresh ?? [true];
  let freshIndex = 0;
  const driver: CdpClickDriver = {
    getState: () => {
      calls.push("state");
      return state(options.state);
    },
    isViewTokenFresh: (token) => {
      calls.push(`fresh:${token}`);
      const answer = fresh[Math.min(freshIndex, fresh.length - 1)] ?? false;
      freshIndex += 1;
      return answer;
    },
    readTrustedOrigin: async () => {
      calls.push("origin");
      return options.origin ? options.origin() : trusted;
    },
    clickAt: async (x, y) => {
      calls.push(`click:${x},${y}`);
      if (options.click) await options.click();
    },
  };
  return { driver, calls, clicks: () => calls.filter((c) => c.startsWith("click:")).length };
}

const point: CdpClickPoint = { x: 80, y: 40, viewToken: "view-1" };
const clickSave: ComputerUseAction = { verb: "click", target: { id: "save", label: "Save" }, deliveryMethod: "pointer" };

describe("cdpClickSend: the browser click as a send with an honest result (#3515)", () => {
  it("clicks once after the checks, and reports the click as sent but unverified", async () => {
    const { driver, calls } = fakeDriver();
    const result = await cdpClickSend(driver, point)(clickSave);
    expect(calls).toEqual(["state", "fresh:view-1", "origin", "fresh:view-1", "state", "click:80,40"]);
    expect(result).toMatchObject({ action: clickSave, outcome: "unverifiable", disposition: makeDisposition("delivered_unverified") });
    expect(verdictFor(result).verdict).toBe("look_again");
  });

  it("refuses a stale look with nothing sent, before and after the origin read", async () => {
    const before = fakeDriver({ fresh: [false] });
    const staleFirst = await cdpClickSend(before.driver, point)(clickSave);
    expect(before.calls).toEqual(["state", "fresh:view-1"]);

    const during = fakeDriver({ fresh: [true, false] });
    const staleAfterOrigin = await cdpClickSend(during.driver, point)(clickSave);
    expect(during.calls).toEqual(["state", "fresh:view-1", "origin", "fresh:view-1"]);

    for (const result of [staleFirst, staleAfterOrigin]) {
      expect(result).toMatchObject({ outcome: "stale_target", disposition: makeDisposition("not_delivered") });
      expect(verdictFor(result).verdict).toBe("look_again");
    }
  });

  it("binds the click to the coordinates and token of the original look", async () => {
    const input = { ...point };
    const { driver, calls } = fakeDriver({ origin: async () => {
      input.x = 900;
      input.viewToken = "view-2";
      return trusted;
    } });
    const send = cdpClickSend(driver, input);
    input.y = 500;
    await send(clickSave);
    expect(calls.at(-1)).toBe("click:80,40");
    expect(calls).not.toContain("fresh:view-2");
  });

  it("sends nothing when the browser closes during the origin read", async () => {
    const session = { closed: false };
    const { driver, clicks } = fakeDriver({ state: session, origin: async () => {
      session.closed = true;
      return trusted;
    } });
    const result = await cdpClickSend(driver, point)(clickSave);
    expect(clicks()).toBe(0);
    expect(result).toMatchObject({ outcome: "driver_refused", disposition: makeDisposition("not_delivered") });
  });

  it("refuses an origin that does not verify as a policy refusal, with nothing sent", async () => {
    expect(spoofed.ok).toBe(false);
    const { driver, clicks } = fakeDriver({ origin: async () => spoofed });
    const result = await cdpClickSend(driver, point)(clickSave);
    expect(clicks()).toBe(0);
    expect(result).toMatchObject({
      outcome: "policy_refused",
      policyRefusalCode: "untrusted_origin_source",
      disposition: makeDisposition("not_delivered"),
    });
    expect(verdictFor(result)).toMatchObject({ verdict: "stop", recovery: "Ask the person." });
  });

  it("refuses when the origin read throws, with nothing sent and without its message", async () => {
    const { driver, clicks } = fakeDriver({
      origin: async () => {
        throw new Error("read failed at http://127.0.0.1:3383/?token=secret-abc");
      },
    });
    const result = await cdpClickSend(driver, point)(clickSave);
    expect(clicks()).toBe(0);
    expect(result).toMatchObject({ outcome: "driver_refused", disposition: makeDisposition("not_delivered") });
    expect(result.detail).not.toContain("secret-abc");
  });

  it("refuses an ended or closed session with nothing sent", async () => {
    for (const over of [{ sessionEnded: true }, { closed: true }]) {
      const { driver, calls } = fakeDriver({ state: over });
      const result = await cdpClickSend(driver, point)(clickSave);
      expect(calls).toEqual(["state"]);
      expect(result).toMatchObject({ outcome: "driver_refused", disposition: makeDisposition("not_delivered") });
    }
  });

  it("refuses a step that is not a pointer click, or a bad point, with nothing read or sent", async () => {
    const { driver, calls } = fakeDriver();
    const notClick = await cdpClickSend(driver, point)({ verb: "type", text: "hunter2" });
    const accessibility = await cdpClickSend(driver, point)({ ...clickSave, deliveryMethod: "accessibility_action" });
    const badPoints = await Promise.all(
      [{ ...point, x: Number.NaN }, { ...point, y: -1 }, { ...point, x: Infinity }, { ...point, viewToken: "" }].map((p) =>
        cdpClickSend(driver, p)(clickSave),
      ),
    );
    expect(calls).toEqual([]);
    expect(notClick).toMatchObject({ outcome: "unsupported", disposition: makeDisposition("not_delivered") });
    expect(JSON.stringify(notClick)).not.toContain("hunter2");
    expect(accessibility).toMatchObject({ outcome: "unsupported", disposition: makeDisposition("not_delivered") });
    for (const result of badPoints) {
      expect(result).toMatchObject({ outcome: "driver_refused", disposition: makeDisposition("not_delivered") });
    }
  });

  it("never reports a click that threw as not sent, and never retries it", async () => {
    const errors = [
      new Error("WebSocket closed before mousePressed reply: ws://127.0.0.1:9222/devtools?token=secret-abc"),
      new BrowserDriverGuardError("session_ended", "Cannot dispatch click after browser session has ended."),
    ];
    for (const error of errors) {
      const { driver, clicks } = fakeDriver({
        click: async () => {
          throw error;
        },
      });
      const result = await cdpClickSend(driver, point)(clickSave);
      expect(clicks()).toBe(1);
      expect(result).toMatchObject({ outcome: "lost_reply", disposition: makeDisposition("uncertain") });
      expect(result.disposition.retry).toBe("look_first");
      expect(result.detail).not.toContain("secret-abc");
      expect(verdictFor(result).verdict).toBe("look_again");
      expect(verdictFor(result).recovery).toBeUndefined();
    }
  });

  it("fits dispatchOnce: a foreground pointer click is sent once, and background refuses it before the driver", async () => {
    const made = [createEffectSetting({ input: "foreground" }), createEffectSetting()];
    const [foreground, background] = made.map((m) => {
      if (!m.ok) throw new Error(m.message);
      return m.setting;
    });
    const sent = fakeDriver();
    const viaDispatch = await dispatchOnce(foreground!, { verb: "click", target: { label: "Save" } }, ["pointer"], cdpClickSend(sent.driver, point));
    expect(sent.clicks()).toBe(1);
    expect(viaDispatch).toMatchObject({ action: { deliveryMethod: "pointer" }, disposition: makeDisposition("delivered_unverified") });

    const refused = fakeDriver();
    const blocked = await dispatchOnce(background!, { verb: "click", target: { label: "Save" } }, ["pointer"], cdpClickSend(refused.driver, point));
    expect(refused.calls).toEqual([]);
    expect(blocked).toMatchObject({ outcome: "policy_refused", disposition: makeDisposition("not_delivered") });
  });
});
