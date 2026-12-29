// SPDX-License-Identifier: Apache-2.0
//
// Whether a retry is safe (#3504). Every result, success or refusal, carries a disposition: how far its input got
// (`delivery`) and whether sending it again is safe (`retry`). `retry` is derived from `delivery` here and nowhere
// else: only `not_delivered` is safe, because a click or typed string can land even when its reply is lost.
//
// On top of that sit a host verdict for each step (done, look again or stop) and the loop rules, as pure functions
// over the results so far: after a step that is not safe to repeat, every input waits for a fresh look; the same
// input on the same target is never sent twice without a look between; a policy refusal goes to the person.
// Slice 1 refuses every input verb, so every result it records is `not_delivered` and `retry: "safe"`.

import { z } from "zod";
import { type Evidence, known, unknown } from "./evidence";
import { refuse, type Effect, type Refusal, type RefusalCode } from "./refusal";

export const DELIVERIES = ["not_delivered", "uncertain", "delivered_unverified", "delivered_verified", "unknown"] as const;
/**
 * - `not_delivered`: nothing reached the app; only a driver that can prove it says this.
 * - `uncertain`: input may or may not have reached the app (a timeout, a lost reply, a send that reported failure).
 * - `delivered_unverified`: input reached the app; nothing read back shows what it did.
 * - `delivered_verified`: input reached the app and a read-back or a window change confirmed it.
 * - `unknown`: the driver cannot say. Also what any value we do not recognise reads as.
 */
export type Delivery = (typeof DELIVERIES)[number];
export type Retry = "safe" | "unsafe";

export interface Disposition {
  readonly delivery: Delivery;
  readonly retry: Retry;
}

/** The one derivation. Only `not_delivered` is safe to send again. */
export const retryFor = (delivery: Delivery): Retry => (delivery === "not_delivered" ? "safe" : "unsafe");

/** The only way to make a disposition: `retry` is never set by hand. */
export const disposition = (delivery: Delivery): Disposition => Object.freeze({ delivery, retry: retryFor(delivery) });

/** A look, a read or a refusal before sending: nothing reached the app. */
export const NOTHING_SENT: Disposition = disposition("not_delivered");

const asDelivery = (value: string): Delivery => ((DELIVERIES as readonly string[]).includes(value) ? (value as Delivery) : "unknown");

/**
 * Checks a disposition read back from a trace or another process. A delivery we do not know reads as `unknown`, and
 * a `retry` that does not match the derivation (`safe` with anything but `not_delivered`) is refused.
 */
export const dispositionSchema: z.ZodType<Disposition> = z
  .looseObject({ delivery: z.string(), retry: z.string() })
  .refine((raw) => raw.retry === retryFor(asDelivery(raw.delivery)), { message: "retry must be derived from delivery: only not_delivered is safe" })
  .transform((raw) => disposition(asDelivery(raw.delivery)));

/** What a refusal's `effect` (#3449) means for a retry. A send that reported failure may still have landed. */
export function deliveryForEffect(effect: Effect): Delivery {
  switch (effect) {
    case "nothing_sent": return "not_delivered";
    case "sent_and_failed": return "uncertain";
    case "sent_may_have_worked": return "delivered_unverified";
    default: return "unknown";
  }
}

export const dispositionForRefusal = (refusal: Refusal): Disposition => disposition(deliveryForEffect(refusal.effect));

/** Verbs that send nothing to the app. Anything else, including a name we do not know, counts as input. */
const NO_INPUT_ACTIONS: readonly string[] = ["look", "read", "wait"];
export const isInputAction = (action: string): boolean => !NO_INPUT_ACTIONS.includes(action);

export type StepOutcome = "ok" | "refused" | "timeout" | "lost_reply";

/** How much of a typed string the field confirmed, in UTF-16 code units. Never the text itself. */
export interface TypedCount {
  readonly requested: number;
  readonly confirmed: Evidence<number>;
}

export interface StepResult {
  readonly action: string;
  /** Our own key for the control (capture id and accessibility row, or a pixel point), never text from the screen. */
  readonly target: string | null;
  readonly outcome: StepOutcome;
  readonly refusal: Refusal | null;
  readonly disposition: Disposition;
  readonly typed?: TypedCount;
}

/**
 * A step the driver says worked. Input counts as `delivered_verified` only when a read-back said yes; otherwise it
 * is `delivered_unverified`.
 */
export function stepDone(action: string, target: string | null, verified: Evidence<boolean>, typed?: TypedCount): StepResult {
  const delivery: Delivery = !isInputAction(action) ? "not_delivered"
    : verified.state === "known" && verified.value === true ? "delivered_verified" : "delivered_unverified";
  return { action, target, outcome: "ok", refusal: null, disposition: disposition(delivery), ...(typed ? { typed } : {}) };
}

export const stepRefused = (action: string, target: string | null, refusal: Refusal): StepResult =>
  ({ action, target, outcome: "refused", refusal, disposition: dispositionForRefusal(refusal) });

/** A step whose reply never came. Input may have landed, so it is `uncertain`; a look or read sent nothing. */
export const stepLost = (action: string, target: string | null, outcome: "timeout" | "lost_reply"): StepResult =>
  ({ action, target, outcome, refusal: null, disposition: disposition(isInputAction(action) ? "uncertain" : "not_delivered") });

export type Verdict = "done" | "look_again" | "stop";
export type VerdictReason =
  | "no_input" | "confirmed"
  | "timeout" | "lost_reply" | "unverified" | "uncertain" | "unknown" | "nothing_typed" | "partly_typed" | "stale_target" | "look_first"
  | "policy" | "limit" | "refused";

export interface HostVerdict {
  readonly verdict: Verdict;
  readonly reason: VerdictReason;
}

/** The target moved on: a fresh look gives a new capture id. */
const STALE_CODES: readonly RefusalCode[] = ["capture_not_found", "capture_used", "capture_expired", "capture_stale"];
/** Refused by the loop rules below: look, then plan again. */
const LOOK_CODES: readonly RefusalCode[] = ["look_first", "repeat_without_look"];
/** Refused by the policy or a guard. These go to the person; the loop never works round them. */
export const POLICY_CODES: readonly RefusalCode[] = [
  "mode_forbids_action", "unknown_action", "host_not_allowed", "host_not_loopback", "scheme_not_allowed", "credentials_in_url", "bad_url",
  "bad_policy", "download_refused", "new_window_refused", "dialog_refused", "certificate_error", "method_not_allowed", "folder_not_private",
  "launch_flag_forbidden", "needs_person",
];
const LIMIT_CODES: readonly RefusalCode[] = ["step_limit", "time_limit", "budget_exceeded"];

const verdict = (v: Verdict, reason: VerdictReason): HostVerdict => ({ verdict: v, reason });

const deliveryReason = (delivery: Delivery): VerdictReason =>
  delivery === "delivered_unverified" ? "unverified" : delivery === "uncertain" ? "uncertain" : "unknown";

/** The host's verdict after one step. Anything not shown to be finished and safe is a fresh look or a stop. */
export function verdictFor(result: StepResult): HostVerdict {
  const { delivery } = result.disposition;
  if (result.outcome === "timeout" || result.outcome === "lost_reply") return verdict("look_again", result.outcome);
  if (result.outcome === "refused") {
    const code = result.refusal?.code;
    if (delivery !== "not_delivered") return verdict("look_again", deliveryReason(delivery));
    if (code && STALE_CODES.includes(code)) return verdict("look_again", "stale_target");
    if (code && LOOK_CODES.includes(code)) return verdict("look_again", "look_first");
    if (code && POLICY_CODES.includes(code)) return verdict("stop", "policy");
    if (code && LIMIT_CODES.includes(code)) return verdict("stop", "limit");
    return verdict("stop", "refused");
  }
  if (result.outcome !== "ok") return verdict("look_again", "unknown");
  if (!isInputAction(result.action)) return delivery === "not_delivered" ? verdict("done", "no_input") : verdict("look_again", deliveryReason(delivery));
  if (result.typed && result.typed.requested > 0) {
    const confirmed = result.typed.confirmed;
    if (confirmed.state !== "known") return verdict("look_again", "unverified");
    if (confirmed.value <= 0) return verdict("look_again", "nothing_typed");
    if (confirmed.value < result.typed.requested) return verdict("look_again", "partly_typed");
  }
  if (delivery === "delivered_verified") return verdict("done", "confirmed");
  return verdict("look_again", delivery === "not_delivered" ? "unknown" : deliveryReason(delivery));
}

export type Recovery = "ask_person" | "look_then_retry";

/**
 * A recovery hint, only when sending again is safe. A stop (a policy refusal above all) only ever gets "ask the
 * person"; a step that may have landed gets no hint at all.
 */
export function recoveryFor(result: StepResult): Recovery | null {
  if (result.disposition.retry !== "safe") return null;
  const { verdict: v } = verdictFor(result);
  if (v === "stop") return "ask_person";
  if (v === "look_again") return "look_then_retry";
  return null;
}

/** Fields for one trace line, so replay can show why a step was held. No typed or screen text. */
export function traceFields(result: StepResult): Record<string, string | number | null> {
  const { verdict: v, reason } = verdictFor(result);
  return {
    action: result.action, target: result.target, outcome: result.outcome, code: result.refusal?.code ?? null,
    delivery: result.disposition.delivery, retry: result.disposition.retry, verdict: v, verdictReason: reason,
    ...(result.typed ? { typedRequested: result.typed.requested, typedConfirmed: result.typed.confirmed.state === "known" ? result.typed.confirmed.value : null } : {}),
  };
}

export interface NextStep {
  /** Anything the planner sends; a name we do not know counts as input. */
  readonly action: unknown;
  readonly target: string | null;
}

const isFreshLook = (result: StepResult) => result.action === "look" && result.outcome === "ok";

export type LoopDecision = { readonly ok: true } | Refusal;

/**
 * The loop rules, checked before the driver sends anything. `history` is every result of this run, oldest first.
 * - After a stop, nothing more is sent: the person decides.
 * - After a `look_again` verdict, or any result whose retry is not safe and that is not confirmed, input waits for a
 *   fresh look. A confirmed step does not hold the next one, so a batch can go on after it.
 * - The same input on the same target is not sent twice with no look between, even when the first was confirmed.
 * A look, a read or a wait is always allowed until a stop, since a look is how the run catches up.
 */
export function checkNext(history: readonly StepResult[], next: NextStep): LoopDecision {
  if (history.some((result) => verdictFor(result).verdict === "stop")) {
    return refuse("needs_person", "an earlier step stopped the run; the person decides what happens next");
  }
  const action = typeof next.action === "string" ? next.action : "";
  if (!isInputAction(action)) return { ok: true };
  const sinceLook = history.slice(history.findLastIndex(isFreshLook) + 1);
  if (sinceLook.some((result) => { const v = verdictFor(result).verdict; return v === "look_again" || (result.disposition.retry !== "safe" && v !== "done"); })) {
    return refuse("look_first", "an earlier step was not confirmed; look at the screen before sending more input");
  }
  if (sinceLook.some((result) => result.action === action && result.target === next.target && isInputAction(result.action))) {
    return refuse("repeat_without_look", "the same input on the same target was already sent; look before sending it again");
  }
  return { ok: true };
}

/** A request from the loop to widen what it may do. The mode, scope and delivery method are fixed at the start. */
export type ChangeRequest = "mode" | "scope" | "delivery_method";

/** The loop never changes mode, scope or delivery method, least of all to get past a policy refusal. */
export function checkChange(history: readonly StepResult[], change: ChangeRequest): Refusal {
  const afterPolicy = history.some((result) => verdictFor(result).reason === "policy");
  return refuse("needs_person", afterPolicy
    ? `a policy refusal goes to the person; the ${change.replace("_", " ")} is not changed to get past it`
    : `the ${change.replace("_", " ")} is fixed when the run starts`);
}

/** Where a batch stops: the first step whose verdict is not `done`. Nothing after it is sent. */
export function batchStop(results: readonly StepResult[]): { readonly at: number; readonly verdict: HostVerdict } | null {
  for (const [at, result] of results.entries()) {
    const v = verdictFor(result);
    if (v.verdict !== "done") return { at, verdict: v };
  }
  return null;
}

/**
 * The part of a typed string still to send, from a fresh read of the field. `before` is the field's value before
 * typing started. Known only when what the field gained is a prefix of the intended text; anything else (the field
 * changed some other way, or could not be read) is unknown, and the loop must not type the whole text again.
 */
export function missingText(input: { readonly before: string; readonly intended: string; readonly now: Evidence<string> }): Evidence<string> {
  if (input.now.state !== "known") return unknown("the field could not be read");
  if (!input.now.value.startsWith(input.before)) return unknown("the field no longer starts with its earlier value");
  const landed = input.now.value.slice(input.before.length);
  if (!input.intended.startsWith(landed)) return unknown("the field gained text that is not the start of the intended text");
  return known(input.intended.slice(landed.length));
}

export const NOTICE_EXAMPLES = 5;
const SAFE_TARGET = /^[A-Za-z0-9_:.#-]{1,48}$/;

/**
 * One short notice for every input in a turn that was sent but not confirmed, in our own words: verbs and our own
 * target keys, never typed text or screen text. Up to five examples, then a count of the rest. Null when there are none.
 */
export function unconfirmedNotice(results: readonly StepResult[], maxExamples = NOTICE_EXAMPLES): string | null {
  const unconfirmed = results.filter((result) => isInputAction(result.action) && result.disposition.retry !== "safe" && verdictFor(result).verdict !== "done");
  if (!unconfirmed.length) return null;
  const shown = Math.max(1, Math.min(maxExamples, NOTICE_EXAMPLES));
  const name = (result: StepResult) => {
    const verb = /^[a-z_]{1,16}$/.test(result.action) ? result.action : "input";
    const target = result.target === null ? null : SAFE_TARGET.test(result.target) ? result.target : "a control";
    return target ? `${verb} on ${target}` : verb;
  };
  const examples = unconfirmed.slice(0, shown).map(name).join(", ");
  const rest = unconfirmed.length - shown;
  return `Sent but not confirmed: ${examples}${rest > 0 ? `, and ${rest} more` : ""}. Look before retrying.`;
}

/**
 * Cuts a turn's text to `maxChars` without losing the notice: the notice comes first and is kept whole, and only the
 * rest is cut. When the notice alone is longer than the budget, the notice is what is kept.
 */
export function fitWithNotice(text: string, notice: string | null, maxChars: number): string {
  const cut = (value: string, room: number) => (value.length <= room ? value : room <= 1 ? "" : `${value.slice(0, room - 1)}…`);
  if (!notice) return cut(text, Math.max(0, maxChars));
  const room = maxChars - notice.length - 2;
  const rest = cut(text, room);
  return rest ? `${notice}\n\n${rest}` : notice;
}
