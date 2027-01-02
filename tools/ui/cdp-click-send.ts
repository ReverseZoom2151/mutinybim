// SPDX-License-Identifier: Apache-2.0
//
// Part of permitzip/mutinybim#3515: the browser driver's pointer click as a
// `send` that returns main's `ActionResult`.
//
// `cdp-browser-driver.ts`'s `clickAt` sends three raw mouse events and returns
// nothing, so a caller cannot tell a click that was refused from one that went
// out, or one that went out from one that worked. This wraps one click on one
// point of one look as `(action) => Promise<ActionResult>`, the shape
// `dispatchOnce` in `action-effects.ts` takes, with an honest delivery:
//
// - Refused before sending, with nothing sent (`not_delivered`): a step that
//   is not a click or not a pointer click (`unsupported`), a point that is not
//   a finite, non-negative pair (`driver_refused`), a closed or ended session
//   (`driver_refused`), a look whose view token is no longer fresh
//   (`stale_target`), and a page whose trusted origin does not verify
//   (`policy_refused`, with the guard's code). An origin read that throws also
//   sends nothing; its detail gives only the error's class.
// - Freshness is checked again after the origin read, right before the click,
//   because the read awaits and the page can navigate meanwhile.
// - A click that went out is `delivered_unverified` and `unverifiable`: the
//   driver has no proof the click did anything, so `verdictFor` asks for a
//   look. Proof is the caller's job, for example an expected change.
// - A `clickAt` that throws may already have sent the press, so it is never
//   reported as not sent: it is `lost_reply` with `uncertain` delivery, and the
//   error's message stays out of the detail.
// - It never retries. Each call to the returned `send` clicks at most once.
//
// It reads the driver's state and trusted origin and sends only through
// `clickAt`. Nothing calls it yet.

import type { CdpBrowserDriver } from "./cdp-browser-driver";
import { makeDisposition, type ActionDelivery, type ActionOutcome, type ActionResult, type ComputerUseAction } from "./action-retry-safety";
import { classifyReadError } from "./fail-closed-evidence";

/** The parts of the driver a click needs. A fake driver in a test implements only these. */
export type CdpClickDriver = Pick<CdpBrowserDriver, "getState" | "isViewTokenFresh" | "readTrustedOrigin" | "clickAt">;

/** One point on one look: the view token is the one `captureViewSnapshot` returned for the look the point came from. */
export interface CdpClickPoint {
  readonly x: number;
  readonly y: number;
  readonly viewToken: string;
}

/** The delivery method `action-effects.ts` declares for a real pointer click. */
const POINTER_METHOD = "pointer";

function result(
  action: ComputerUseAction,
  delivery: ActionDelivery,
  outcome: ActionOutcome,
  detail: string,
  policyRefusalCode?: string,
): ActionResult {
  // A click carries no text, but a caller's action might: it never goes back out.
  const { text: _text, ...rest } = action;
  return {
    action: rest,
    disposition: makeDisposition(delivery),
    outcome,
    detail,
    ...(policyRefusalCode !== undefined ? { policyRefusalCode } : {}),
  };
}

const validPoint = (point: CdpClickPoint): boolean =>
  Number.isFinite(point.x) && Number.isFinite(point.y) && point.x >= 0 && point.y >= 0 && point.viewToken.length > 0;

/**
 * Returns a `send` that clicks `point` once through `driver.clickAt`, or refuses with nothing sent. See the header for
 * each result. The action's `deliveryMethod`, when set, must be `pointer`: a step chosen as an accessibility click is
 * never sent as a pointer click.
 */
export function cdpClickSend(driver: CdpClickDriver, input: CdpClickPoint): (action: ComputerUseAction) => Promise<ActionResult> {
  // The caller may reuse its input object while the origin check is pending.
  const point = { x: input.x, y: input.y, viewToken: input.viewToken };
  const sessionOver = () => {
    const state = driver.getState();
    return state.closed || state.sessionEnded;
  };
  return async (action) => {
    if (action.verb !== "click") {
      return result(action, "not_delivered", "unsupported", `This send only clicks; "${action.verb}" was not sent.`);
    }
    if (action.deliveryMethod !== undefined && action.deliveryMethod !== POINTER_METHOD) {
      return result(action, "not_delivered", "unsupported", `This send clicks only by pointer; a ${action.deliveryMethod} click was not sent.`);
    }
    if (!validPoint(point)) {
      return result(action, "not_delivered", "driver_refused", "The click point is not a finite, non-negative point on a look. Nothing was sent.");
    }
    if (sessionOver()) {
      return result(action, "not_delivered", "driver_refused", "The browser session has ended. Nothing was sent.");
    }
    if (!driver.isViewTokenFresh(point.viewToken)) {
      return result(action, "not_delivered", "stale_target", "The look the point came from is no longer current. Nothing was sent.");
    }

    let origin: Awaited<ReturnType<CdpClickDriver["readTrustedOrigin"]>>;
    try {
      origin = await driver.readTrustedOrigin();
    } catch (error) {
      const { classification } = classifyReadError(error);
      return result(action, "not_delivered", "driver_refused", `The page's origin could not be read (${classification}). Nothing was sent.`);
    }
    if (!origin.ok) {
      return result(action, "not_delivered", "policy_refused", "The page's origin did not verify. Nothing was sent.", origin.code);
    }
    // The origin read awaited; the page may have moved on since the first check.
    if (!driver.isViewTokenFresh(point.viewToken)) {
      return result(action, "not_delivered", "stale_target", "The look went stale while the origin was read. Nothing was sent.");
    }

    if (sessionOver()) {
      return result(action, "not_delivered", "driver_refused", "The browser session ended during the origin check. Nothing was sent.");
    }
    try {
      await driver.clickAt(point.x, point.y);
    } catch {
      return result(action, "uncertain", "lost_reply", "The click threw after it started; the press may have gone out. Look before doing anything else.");
    }
    return result(action, "delivered_unverified", "unverifiable", "The click was sent; the driver has no proof it did anything.");
  };
}
