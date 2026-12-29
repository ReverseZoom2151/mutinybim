// SPDX-License-Identifier: Apache-2.0
//
// The loop guard for agent mode (#3518). Step, time and action limits end a run eventually; this notices the
// common ways a screen agent wastes one long before that: the same action again on a screen that does not change,
// the same click on the same screen over and over, and moving between a few screens without reaching a new one.
//
// It is checked by this code after every step, never by a model. It only stops or refuses: it never retries or
// sends an action on the model's behalf. Its thresholds are fixed when the session starts. Every decision carries
// a code and a reason in our own words, ready for the trace. All of it is pure: state in, state and decision out,
// with the clock and the sleep injected into the settle wait.

import { z } from "zod";
import { sha384 } from "./trace";

// ---------------------------------------------------------------------------------------------------------------
// Screen signature

/**
 * Clock times, which change on their own and must not count as a change of screen. Masked: `h:mm:ss` (with optional
 * fractions and a UTC `Z`), `hh:mm` with a two-digit hour, and `h:mm` followed by am or pm. A bare `h:mm` such as
 * a `1:50` drawing scale is kept, as are page numbers, counts and dates.
 */
const CLOCK_PATTERNS: readonly RegExp[] = [
  /(?<![\d:.])(?:[01]?\d|2[0-3]):[0-5]\d:[0-5]\d(?:[.,]\d{1,6})?Z?(?:\s?[ap]\.?m\.?)?(?![\w:])/giu,
  /(?<![\d:.])(?:0?\d|1[0-2]):[0-5]\d\s?[ap]\.?m\.?(?!\w)/giu,
  /(?<![\d:.])(?:[01]\d|2[0-3]):[0-5]\d(?![\w:])/gu,
];
export const CLOCK_MASK = "<time>";

/** The text an agent saw, normalised for comparison: clock times masked, whitespace collapsed. */
export function normaliseScreenText(text: string): string {
  let out = text.normalize("NFC");
  for (const pattern of CLOCK_PATTERNS) out = out.replace(pattern, CLOCK_MASK);
  return out.replace(/\s+/gu, " ").trim();
}

export interface ScreenSignature {
  /** sha384 of the normalised accessibility summary. */
  readonly textSha384: string;
  /** sha384 of the screenshot, so a canvas that changes with no tree change still counts. */
  readonly screenshotSha384: string;
  /** sha384 of both together: the key a screen is known by. */
  readonly key: string;
}

const HEX_384 = /^[0-9a-f]{96}$/u;

/** Signs what the agent saw. The screenshot digest must be a sha384 hex digest. */
export function screenSignature(summary: string, screenshotSha384: string): ScreenSignature {
  if (!HEX_384.test(screenshotSha384)) throw new Error("the screenshot digest must be sha384 hex");
  const textSha384 = sha384(normaliseScreenText(summary));
  return { textSha384, screenshotSha384, key: sha384(`${textSha384}\n${screenshotSha384}`) };
}

export const sameScreen = (a: ScreenSignature, b: ScreenSignature): boolean => a.key === b.key;

// ---------------------------------------------------------------------------------------------------------------
// Thresholds

export interface LoopThresholds {
  /** The same action this many times in a row with no change is `stuck`. */
  readonly stuckAfter: number;
  /** Identical clicks allowed on one screen; the next one is refused. */
  readonly maxSameClick: number;
  /** Returns to already seen screens, with no new screen in between, that end the run as `circling`. */
  readonly circleAfter: number;
}

export const DEFAULT_LOOP_THRESHOLDS: LoopThresholds = Object.freeze({ stuckAfter: 2, maxSameClick: 2, circleAfter: 3 });

const thresholdsInput = z.strictObject({
  stuckAfter: z.number().int().min(2).max(5),
  maxSameClick: z.number().int().min(1).max(5),
  circleAfter: z.number().int().min(2).max(10),
});

// ---------------------------------------------------------------------------------------------------------------
// Actions and decisions

/** One step's action as the guard compares it. `target` is the element index, point or key, as the driver names it. */
export interface GuardAction {
  readonly name: string;
  readonly target?: string;
  /** For scroll: the direction, so a stuck scroll can suggest the other one. */
  readonly direction?: "up" | "down" | "left" | "right";
}

const actionKey = (action: GuardAction): string => JSON.stringify([action.name, action.target ?? null, action.direction ?? null]);

export type LoopCode = "ok" | "no_change" | "stuck" | "repeat_limit" | "circling";

export interface LoopDecision {
  readonly code: LoopCode;
  /** `continue` lets the run go on; `refuse` stops this action; `stop_step` tells the model; `end_run` hands back. */
  readonly effect: "continue" | "refuse" | "stop_step" | "end_run";
  /** Our own words, never text read from the screen. */
  readonly reason: string;
  /** For a stuck scroll, once per screen: the other direction to try. */
  readonly suggest?: GuardAction;
}

/** The trace line for a decision. */
export function loopTraceRecord(decision: LoopDecision, step: number): { kind: "loop_guard"; step: number; code: LoopCode; effect: LoopDecision["effect"]; reason: string; suggest?: GuardAction } {
  return { kind: "loop_guard", step, code: decision.code, effect: decision.effect, reason: decision.reason, ...(decision.suggest ? { suggest: decision.suggest } : {}) };
}

// ---------------------------------------------------------------------------------------------------------------
// State

export interface LoopState {
  readonly thresholds: LoopThresholds;
  readonly step: number;
  /** Screens seen so far, by key. */
  readonly seen: ReadonlySet<string>;
  /** Identical clicks per screen and action, keyed `screen|action`. */
  readonly clicks: ReadonlyMap<string, number>;
  /** The last action and how many times in a row it changed nothing. */
  readonly lastAction: string | null;
  readonly unchangedRun: number;
  /** Returns to seen screens since the last new one. */
  readonly returnRun: number;
  /** Screens where a stuck scroll has already had its suggestion. */
  readonly suggestedOn: ReadonlySet<string>;
  readonly ended: boolean;
}

/** Starts the guard for one session. Thresholds outside the allowed range, or unknown fields, are an error. */
export function startLoopGuard(first: ScreenSignature, thresholds: unknown = DEFAULT_LOOP_THRESHOLDS): { ok: true; state: LoopState } | { ok: false; reason: string } {
  const parsed = thresholdsInput.safeParse(thresholds);
  if (!parsed.success) return { ok: false, reason: "the loop thresholds have unknown fields or values out of range" };
  return {
    ok: true,
    state: {
      thresholds: Object.freeze({ ...parsed.data }),
      step: 0,
      seen: new Set([first.key]),
      clicks: new Map(),
      lastAction: null,
      unchangedRun: 0,
      returnRun: 0,
      suggestedOn: new Set(),
      ended: false,
    },
  };
}

const OK: LoopDecision = { code: "ok", effect: "continue", reason: "the action may go ahead" };
const ENDED: LoopDecision = { code: "circling", effect: "end_run", reason: "the run already ended for circling" };

/** Before an action: refuses a click that has already been made the allowed number of times on this screen. */
export function checkBeforeAction(state: LoopState, screen: ScreenSignature, action: GuardAction): LoopDecision {
  if (state.ended) return ENDED;
  if (action.name !== "click") return OK;
  const count = state.clicks.get(`${screen.key}|${actionKey(action)}`) ?? 0;
  if (count >= state.thresholds.maxSameClick) {
    return { code: "repeat_limit", effect: "refuse", reason: `the same click was already made ${count} times on this screen` };
  }
  return OK;
}

const OTHER_WAY = { up: "down", down: "up", left: "right", right: "left" } as const;

/**
 * After an action: records what happened and decides. `changed` is the settle wait's outcome; anything but a
 * settled change is treated as no change, so "no change" is never reported as success.
 */
export function afterAction(
  state: LoopState,
  step: { readonly before: ScreenSignature; readonly action: GuardAction; readonly after: ScreenSignature; readonly settle: SettleOutcome },
): { state: LoopState; decision: LoopDecision } {
  if (state.ended) return { state, decision: ENDED };
  const key = actionKey(step.action);
  const clicks = new Map(state.clicks);
  if (step.action.name === "click") {
    const clickKey = `${step.before.key}|${key}`;
    clicks.set(clickKey, (clicks.get(clickKey) ?? 0) + 1);
  }
  const base = { ...state, step: state.step + 1, clicks, lastAction: key };
  const changed = step.settle !== "no_change" && step.settle !== "unknown" && !sameScreen(step.before, step.after);

  if (!changed) {
    const unchangedRun = state.lastAction === key ? state.unchangedRun + 1 : 1;
    const next: LoopState = { ...base, unchangedRun };
    if (unchangedRun < state.thresholds.stuckAfter) {
      const why = step.settle === "unknown" ? "the screen could not be read after the action" : "the screen did not change after the action";
      return { state: next, decision: { code: "no_change", effect: "continue", reason: why } };
    }
    const reason = `the same action changed nothing ${unchangedRun} times in a row`;
    const direction = step.action.direction;
    if (step.action.name === "scroll" && direction && !state.suggestedOn.has(step.before.key)) {
      const suggestedOn = new Set(state.suggestedOn).add(step.before.key);
      return {
        state: { ...next, suggestedOn },
        decision: { code: "stuck", effect: "stop_step", reason: `${reason}; the end of the scroll may be reached`, suggest: { ...step.action, direction: OTHER_WAY[direction] } },
      };
    }
    return { state: next, decision: { code: "stuck", effect: "stop_step", reason } };
  }

  if (!state.seen.has(step.after.key)) {
    const seen = new Set(state.seen).add(step.after.key);
    return { state: { ...base, seen, unchangedRun: 0, returnRun: 0 }, decision: OK };
  }
  const returnRun = state.returnRun + 1;
  if (returnRun >= state.thresholds.circleAfter) {
    return {
      state: { ...base, unchangedRun: 0, returnRun, ended: true },
      decision: { code: "circling", effect: "end_run", reason: `returned to screens already seen ${returnRun} times without reaching a new one` },
    };
  }
  return { state: { ...base, unchangedRun: 0, returnRun }, decision: OK };
}

// ---------------------------------------------------------------------------------------------------------------
// Settle wait

/** `changed`: a new screen that held. `still_changing`: it changed but never held before the timeout. */
export type SettleOutcome = "changed" | "still_changing" | "no_change" | "unknown";

export interface SettleOptions {
  readonly before: ScreenSignature;
  /** Reads the screen now. A throw or a null is an unreadable look. */
  readonly look: () => Promise<ScreenSignature | null>;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  /** Between looks. */
  readonly pollMs?: number;
  /** How long a changed screen must stay the same. */
  readonly holdMs?: number;
  /** Give up after this long. */
  readonly timeoutMs?: number;
}

export interface SettleResult {
  readonly outcome: SettleOutcome;
  /** The last screen read; `before` when nothing could be read. */
  readonly screen: ScreenSignature;
  readonly waitedMs: number;
  readonly looks: number;
  readonly reason: string;
}

export const DEFAULT_SETTLE = Object.freeze({ pollMs: 100, holdMs: 300, timeoutMs: 3_000 });

/** Polls until the screen changes and holds for `holdMs`, or the timeout passes. It never acts on the page. */
export async function settle(options: SettleOptions): Promise<SettleResult> {
  const pollMs = Math.max(10, options.pollMs ?? DEFAULT_SETTLE.pollMs);
  const holdMs = Math.max(0, options.holdMs ?? DEFAULT_SETTLE.holdMs);
  const timeoutMs = Math.max(0, options.timeoutMs ?? DEFAULT_SETTLE.timeoutMs);
  const start = options.now();
  let last: ScreenSignature | null = null;
  let since = start;
  let looks = 0;
  let unreadable = 0;
  for (;;) {
    let screen: ScreenSignature | null;
    try {
      screen = await options.look();
    } catch {
      screen = null;
    }
    looks += 1;
    const t = options.now();
    if (screen === null) unreadable += 1;
    else if (last === null || !sameScreen(screen, last)) {
      last = screen;
      since = t;
    }
    const waitedMs = t - start;
    if (last !== null && !sameScreen(last, options.before) && t - since >= holdMs) {
      return { outcome: "changed", screen: last, waitedMs, looks, reason: "the screen changed and held" };
    }
    if (waitedMs >= timeoutMs) {
      if (last === null) return { outcome: "unknown", screen: options.before, waitedMs, looks, reason: "the screen could not be read" };
      if (!sameScreen(last, options.before)) return { outcome: "still_changing", screen: last, waitedMs, looks, reason: "the screen changed but did not hold" };
      return { outcome: "no_change", screen: last, waitedMs, looks, reason: unreadable > 0 ? "no change was seen, and some looks could not be read" : "no change was seen" };
    }
    await options.sleep(pollMs);
  }
}
