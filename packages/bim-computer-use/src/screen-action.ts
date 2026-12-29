// SPDX-License-Identifier: Apache-2.0
//
// The one gate a model's reply passes before it becomes a screen action (#3512). A reply is untrusted text: it can
// name a verb we do not have, a target it invented or kept from an earlier look, a verb the element does not offer,
// or a value of the wrong type. The gate checks, in this order, and refuses at the first failure:
//
//   1. the reply is a plain object with only `verb`, `target` and `value`, and `verb` and `target` are strings;
//   2. `verb` is an own key of a fixed verb table, so inherited names such as `constructor` never match;
//   3. the value has the type that verb expects, and no string value starts like an option;
//   4. `target` is a ref offered in the current look, not an earlier one;
//   5. that element listed the verb among its own actions;
//   6. the policy then runs on our own action name, as for every other action.
//
// Each table entry builds the whole driver call itself, from our own constants and the element the look offered.
// Model text never becomes a verb, a ref, a key name or an option; only a checked `type` text travels, as data.

import { type CaptureId } from "./capture";
import { type Evidence } from "./evidence";
import { checkAction, type ActionName, type Policy, type SessionClock } from "./policy";
import { refuse, type Refusal } from "./refusal";

/** The keys a model may press. Anything else is refused; the driver receives our spelling, never the model's. */
export const SCREEN_KEYS = [
  "Enter", "Tab", "Escape", "Backspace", "Delete", "Space", "Home", "End", "PageUp", "PageDown",
  "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
] as const;
export type ScreenKey = (typeof SCREEN_KEYS)[number];

export const SCROLL_DIRECTIONS = ["up", "down", "left", "right"] as const;
export type ScrollDirection = (typeof SCROLL_DIRECTIONS)[number];

export const MAX_TYPED_LENGTH = 2_000;
export const WAIT_MILLIS = { min: 100, max: 5_000 } as const;

/** What the driver is handed. Built only by the verb table below. */
export type DriverCall =
  | { readonly verb: "look" }
  | { readonly verb: "wait"; readonly millis: number }
  | { readonly verb: "read" | "click"; readonly node: string; readonly captureId: CaptureId }
  | { readonly verb: "type"; readonly node: string; readonly captureId: CaptureId; readonly text: string }
  | { readonly verb: "key"; readonly node: string; readonly captureId: CaptureId; readonly key: ScreenKey }
  | { readonly verb: "scroll"; readonly node: string; readonly captureId: CaptureId; readonly direction: ScrollDirection };

/** An element a look offers the model: our own node id (never shown to the model) and the verbs it advertises. */
export interface OfferedElement {
  readonly node: string;
  readonly actions: readonly ActionName[];
}

interface Offered extends OfferedElement {
  readonly captureId: CaptureId;
}

type ValueCheck<V> = (value: unknown) => { ok: true; value: V } | Refusal;

interface VerbEntry<V> {
  readonly target: "element" | "none";
  readonly value: ValueCheck<V>;
  readonly build: (value: V, element: Offered | null) => DriverCall;
}

const noValue: ValueCheck<null> = (value) =>
  value === undefined ? { ok: true, value: null } : refuse("bad_value", "this verb takes no value");

const oneOf = <T extends string>(list: readonly T[], what: string): ValueCheck<T> => (value) => {
  if (typeof value !== "string") return refuse("bad_value", `the ${what} must be a string`);
  if (value.startsWith("-")) return refuse("value_starts_option", `the ${what} may not start with a dash`);
  const found = list.find((item) => item === value);
  return found === undefined ? refuse("bad_value", `the ${what} is not on the list`) : { ok: true, value: found };
};

const CONTROL_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/;

const typedText: ValueCheck<string> = (value) => {
  if (typeof value !== "string") return refuse("bad_value", "the text to type must be a string");
  if (value.length === 0 || value.length > MAX_TYPED_LENGTH) return refuse("bad_value", `the text to type must be 1 to ${MAX_TYPED_LENGTH} characters`);
  if (value.startsWith("-")) return refuse("value_starts_option", "the text to type may not start with a dash");
  if (CONTROL_CHARS.test(value)) return refuse("bad_value", "the text to type holds control characters");
  return { ok: true, value };
};

const waitMillis: ValueCheck<number> = (value) =>
  typeof value === "number" && Number.isInteger(value) && value >= WAIT_MILLIS.min && value <= WAIT_MILLIS.max
    ? { ok: true, value }
    : refuse("bad_value", `the wait must be a whole number of milliseconds from ${WAIT_MILLIS.min} to ${WAIT_MILLIS.max}`);

const on = (element: Offered | null) => {
  if (!element) throw new Error("an element verb was built without its element");
  return { node: element.node, captureId: element.captureId };
};

const entry = <V>(definition: VerbEntry<V>): VerbEntry<unknown> => definition as VerbEntry<unknown>;

/** The fixed verb table. A null prototype and frozen: only these own keys exist. */
export const VERB_TABLE: Readonly<Record<ActionName, VerbEntry<unknown>>> = Object.freeze(Object.assign(Object.create(null) as Record<ActionName, VerbEntry<unknown>>, {
  look: entry({ target: "none", value: noValue, build: () => ({ verb: "look" }) }),
  wait: entry({ target: "none", value: waitMillis, build: (millis) => ({ verb: "wait", millis }) }),
  read: entry({ target: "element", value: noValue, build: (_, element) => ({ verb: "read", ...on(element) }) }),
  click: entry({ target: "element", value: noValue, build: (_, element) => ({ verb: "click", ...on(element) }) }),
  type: entry({ target: "element", value: typedText, build: (text, element) => ({ verb: "type", ...on(element), text }) }),
  key: entry<ScreenKey>({ target: "element", value: oneOf(SCREEN_KEYS, "key"), build: (key, element) => ({ verb: "key", ...on(element), key }) }),
  scroll: entry<ScrollDirection>({ target: "element", value: oneOf(SCROLL_DIRECTIONS, "direction"), build: (direction, element) => ({ verb: "scroll", ...on(element), direction }) }),
}));

const isVerb = (verb: string): verb is ActionName => Object.prototype.hasOwnProperty.call(VERB_TABLE, verb);

const REPLY_KEYS = new Set(["verb", "target", "value"]);

/**
 * The refs one look offers. Each look gets a new number and its refs carry it (`r<look>-<n>`), so a ref kept from an
 * earlier look is told apart from one that was never offered, and neither ever resolves.
 */
export class ScreenOffers {
  private look = 0;
  private current: { readonly look: number; readonly elements: ReadonlyMap<string, Offered> } | null = null;

  /** Records what a fresh look offers and returns the refs to show the model, in the same order. */
  offer(captureId: CaptureId, elements: readonly OfferedElement[]): string[] {
    this.look += 1;
    const map = new Map<string, Offered>();
    const refs = elements.map((element, index) => {
      const ref = `r${this.look}-${index + 1}`;
      map.set(ref, Object.freeze({ node: element.node, actions: Object.freeze([...element.actions]), captureId }));
      return ref;
    });
    this.current = { look: this.look, elements: map };
    return refs;
  }

  resolve(ref: string): { ok: true; element: Offered } | Refusal {
    const current = this.current;
    const found = current?.elements.get(ref);
    if (current && found) return { ok: true, element: found };
    const match = /^r(\d+)-\d+$/.exec(ref);
    if (match && current && Number(match[1]) < current.look) return refuse("ref_from_earlier_look", "the target was offered by an earlier look; use a ref from the latest look");
    return refuse("ref_not_offered", "the target is not a ref the latest look offered");
  }
}

export type ScreenDecision = { readonly ok: true; readonly action: ActionName; readonly call: DriverCall } | Refusal;

/** Steps 1 to 5: turns an untrusted reply into one driver call, or a refusal. Does not run the policy. */
export function gateReply(offers: ScreenOffers, reply: unknown): ScreenDecision {
  if (typeof reply !== "object" || reply === null || Array.isArray(reply) || Object.getPrototypeOf(reply) !== Object.prototype) {
    return refuse("bad_reply", "the reply must be one object with verb, target and value");
  }
  const fields = reply as Record<string, unknown>;
  if (Object.keys(fields).some((key) => !REPLY_KEYS.has(key)) || Object.getOwnPropertySymbols(fields).length > 0) {
    return refuse("bad_reply", "the reply holds fields other than verb, target and value");
  }
  const { verb, target, value } = fields;
  if (typeof verb !== "string") return refuse("bad_reply", "the verb must be a string");
  if (target !== undefined && typeof target !== "string") return refuse("bad_reply", "the target must be a string");
  if (!isVerb(verb)) return refuse("unknown_verb", "the verb is not in the verb table");
  const definition = VERB_TABLE[verb];
  const checked = definition.value(value);
  if (!checked.ok) return checked;
  if (definition.target === "none") {
    if (target !== undefined) return refuse("bad_reply", `${verb} takes no target`);
    return { ok: true, action: verb, call: definition.build(checked.value, null) };
  }
  if (target === undefined) return refuse("bad_reply", `${verb} needs a target`);
  const resolved = offers.resolve(target);
  if (!resolved.ok) return resolved;
  if (!resolved.element.actions.includes(verb)) return refuse("verb_not_offered", `the target does not offer ${verb}`);
  return { ok: true, action: verb, call: definition.build(checked.value, resolved.element) };
}

export interface ScreenContext {
  readonly offers: ScreenOffers;
  readonly policy: Policy;
  readonly clock: SessionClock;
  readonly pageHost: Evidence<string>;
}

/** The whole gate, steps 1 to 6. Only an `ok` decision may reach the driver. */
export function admitScreenAction(context: ScreenContext, reply: unknown): ScreenDecision {
  const gated = gateReply(context.offers, reply);
  if (!gated.ok) return gated;
  const decision = checkAction(context.policy, context.clock, { action: gated.action, pageHost: context.pageHost });
  return decision.ok ? gated : decision;
}

/** Runs the gate and calls the driver only when every step passed. A refusal is returned, never thrown. */
export async function runScreenAction<T>(context: ScreenContext, reply: unknown, driver: (call: DriverCall) => Promise<T>): Promise<{ ok: true; result: T; call: DriverCall } | Refusal> {
  const decision = admitScreenAction(context, reply);
  if (!decision.ok) return decision;
  return { ok: true, result: await driver(decision.call), call: decision.call };
}
