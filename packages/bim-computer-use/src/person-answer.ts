// SPDX-License-Identifier: Apache-2.0
//
// "Ask" and "hand over" (#3507), first slice: types and pure logic only, no screen and no model calls. The host
// decides from evidence, never the model, whether a step is allowed, asked, handed over or refused. An asked step is
// frozen before the card opens, so what runs after a person's Yes is exactly that step, once. While the person has the
// screen nothing is read or sent, and only the person can give it back.

import { createHash } from "node:crypto";
import { z } from "zod";
import { type Evidence } from "./evidence";
import { type ActionName } from "./policy";
import { type Refusal } from "./refusal";

export const POLICY_ANSWERS = ["allow", "ask", "hand_over", "refuse"] as const;
export type PolicyAnswer = (typeof POLICY_ANSWERS)[number];

// ---------------------------------------------------------------------------------------------------------------
// Provider flags

/** A provider's per-step safety flag, mapped by the `bim-ai` adapter into one neutral shape. */
export interface ProviderFlag {
  readonly action: string;
  /** Text from outside. Shown as plain text only. */
  readonly explanation: string;
  readonly source: string;
}

export const providerFlag: z.ZodType<ProviderFlag> = z.looseObject({
  action: z.string().min(1).max(64),
  explanation: z.string().max(2_000),
  source: z.string().min(1).max(64),
});

/** Reads a provider flag once, where it comes in. A flag that does not parse is reported, never dropped. */
export function readProviderFlag(value: unknown): { ok: true; flag: ProviderFlag } | { ok: false; detail: string } {
  const parsed = providerFlag.safeParse(value);
  if (!parsed.success) return { ok: false, detail: "the provider's safety flag is not in the expected shape" };
  const { action, explanation, source } = parsed.data;
  return { ok: true, flag: Object.freeze({ action, explanation, source }) };
}

// ---------------------------------------------------------------------------------------------------------------
// Plain words for a step

export type StepLabel = "paste" | "quit" | "delete" | "submit";

const MODIFIERS = new Set(["control", "ctrl", "meta", "cmd", "command", "alt", "option", "shift", "super", "win", "os"]);

/**
 * What a key chord does, in plain words: a chord ending in V or Insert reads as paste, Q or F4 as quit, Delete or
 * Backspace as delete, Enter as submit. A lone letter is typing, not a chord, and has no label.
 */
export function chordLabel(keys: readonly string[]): StepLabel | null {
  const names = keys.map((key) => key.trim().toLowerCase()).filter((key) => key.length > 0);
  const last = names.at(-1);
  if (last === undefined) return null;
  const modified = names.slice(0, -1).some((key) => MODIFIERS.has(key));
  if (last === "delete" || last === "del" || last === "backspace") return "delete";
  if (last === "enter" || last === "return") return "submit";
  if (!modified) return null;
  if (last === "v" || last === "insert") return "paste";
  if (last === "q" || last === "f4") return "quit";
  return null;
}

const RISKY_NAME: readonly [RegExp, StepLabel][] = [
  [/\b(delete|remove|erase|discard)\b/i, "delete"],
  [/\b(submit|send|confirm|pay|purchase)\b/i, "submit"],
  [/\b(quit|exit)\b/i, "quit"],
];

/** A control whose accessible name says it deletes, submits or quits. The name only ever makes a step stricter. */
export function controlLabel(target: { readonly role: string; readonly name: string }): StepLabel | null {
  if (!/^(button|menuitem|link)$/i.test(target.role)) return null;
  for (const [pattern, label] of RISKY_NAME) if (pattern.test(target.name)) return label;
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The host's assessment

/** What is on screen, as far as the host can tell. A known protected prompt is handed to the person. */
export type ScreenKind = "ordinary" | "sign_in" | "licence" | "password";
export type HandOverReason = Exclude<ScreenKind, "ordinary"> | "person_stop" | "model_request";

export interface StepEvidence {
  /** What every other rule said (mode, origin, never-touch, stop, stale view). A refusal here always wins. */
  readonly ruling: { readonly ok: true } | Refusal;
  readonly action: ActionName;
  readonly keys?: readonly string[];
  readonly target?: { readonly role: string; readonly name: string };
  readonly screen: Evidence<ScreenKind>;
  readonly providerFlag?: ProviderFlag;
}

export type AskSource = "rule" | "provider";

export type Assessment =
  | { readonly answer: "allow" }
  | { readonly answer: "ask"; readonly source: AskSource; readonly label: StepLabel | null; readonly explanation: string }
  | { readonly answer: "hand_over"; readonly reason: HandOverReason }
  | { readonly answer: "refuse"; readonly refusal: Refusal };

const LOOKS: readonly ActionName[] = ["look", "read", "wait"];

export function assessStep(evidence: StepEvidence): Assessment {
  if (!evidence.ruling.ok) return { answer: "refuse", refusal: evidence.ruling };
  const screen = evidence.screen;
  if (screen.state === "known" && screen.value !== "ordinary") return { answer: "hand_over", reason: screen.value };
  const input = !LOOKS.includes(evidence.action);
  if (input && screen.state !== "known") {
    return { answer: "refuse", refusal: { ok: false, code: "evidence_unknown", effect: "nothing_sent", detail: "what is on screen could not be read, so no input is sent" } };
  }
  const label = (evidence.keys ? chordLabel(evidence.keys) : null) ?? (evidence.target ? controlLabel(evidence.target) : null);
  if (evidence.providerFlag) return { answer: "ask", source: "provider", label, explanation: evidence.providerFlag.explanation };
  if (input && label) return { answer: "ask", source: "rule", label, explanation: `this step would ${label}` };
  return { answer: "allow" };
}

// ---------------------------------------------------------------------------------------------------------------
// The frozen step

export interface FrozenStep {
  readonly action: ActionName;
  /** A deep, frozen copy of the arguments, taken before the card opened. */
  readonly args: unknown;
  /** The view the step's target is bound to. */
  readonly viewId: string;
  readonly providerFlag: ProviderFlag | null;
  /** sha384 of the canonical step: action, arguments, view and flag. */
  readonly digest: string;
}

function canonical(value: unknown, seen: Set<object>): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("not a finite number");
    return JSON.stringify(value);
  }
  if (typeof value !== "object") throw new TypeError(`a ${typeof value} cannot be frozen`);
  if (seen.has(value)) throw new TypeError("the arguments refer to themselves");
  seen.add(value);
  let out: string;
  if (Array.isArray(value)) out = `[${value.map((item) => canonical(item, seen)).join(",")}]`;
  else {
    // A plain object from any realm: its prototype is null or an Object.prototype, whose own prototype is null.
    const proto = Object.getPrototypeOf(value) as object | null;
    if (proto !== null && Object.getPrototypeOf(proto) !== null) throw new TypeError("only plain objects can be frozen");
    out = `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key], seen)}`).join(",")}}`;
  }
  seen.delete(value);
  return out;
}

/** A frozen copy of data `canonical` has already checked: only plain objects, arrays and primitives. */
function frozenCopy(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return Object.freeze(value.map(frozenCopy));
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) {
    // defineProperty, so a key named __proto__ stays a plain field.
    Object.defineProperty(out, key, { value: frozenCopy((value as Record<string, unknown>)[key]), enumerable: true });
  }
  return Object.freeze(out);
}

const stepBody = (action: ActionName, args: unknown, viewId: string, flag: ProviderFlag | null) =>
  canonical({ action, args, viewId, providerFlag: flag }, new Set());

/** Freezes a step. Arguments must be plain JSON data; anything else is refused rather than copied loosely. */
export function freezeStep(action: ActionName, args: unknown, viewId: string, flag: ProviderFlag | null = null): { ok: true; step: FrozenStep } | { ok: false; detail: string } {
  let body: string;
  try {
    body = stepBody(action, args, viewId, flag);
  } catch (error) {
    return { ok: false, detail: `the step's arguments cannot be frozen: ${(error as Error).message}` };
  }
  const copy = frozenCopy(args);
  const ownFlag = flag ? Object.freeze({ action: flag.action, explanation: flag.explanation, source: flag.source }) : null;
  const digest = createHash("sha384").update(body).digest("hex");
  return { ok: true, step: Object.freeze({ action, args: copy, viewId, providerFlag: ownFlag, digest }) };
}

/** True when the step still matches its digest. */
export function frozenStepIntact(step: FrozenStep): boolean {
  try {
    return createHash("sha384").update(stepBody(step.action, step.args, step.viewId, step.providerFlag)).digest("hex") === step.digest;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The session

export type EndReason = "said_no" | "prompt_closed" | "needs_person" | "card_timeout" | "hand_over_timeout" | "stopped";

export interface CardShown {
  readonly step: FrozenStep;
  readonly source: AskSource;
  readonly label: StepLabel | null;
  readonly explanation: string;
  /** sha384 of the screenshot the card showed. */
  readonly screenshotSha384: string;
}

export type SessionState =
  | { readonly kind: "running"; readonly epoch: number; readonly mustLookFirst: boolean }
  | { readonly kind: "asking"; readonly epoch: number; readonly card: CardShown; readonly openedAt: number }
  | { readonly kind: "handed_over"; readonly epoch: number; readonly reason: HandOverReason; readonly since: number }
  | { readonly kind: "ended"; readonly reason: EndReason };

/** Who sent an event. Only `person` can answer a card or resume. */
export type Actor = "person" | "policy" | "model" | "runner";

export type SessionEvent =
  | { readonly type: "ask"; readonly card: CardShown; readonly at: number }
  | { readonly type: "answer"; readonly by: Actor; readonly answer: "yes" | "no"; readonly reason?: string; readonly viewCurrent: boolean; readonly at: number }
  | { readonly type: "prompt_closed"; readonly at: number }
  | { readonly type: "hand_over"; readonly by: Actor; readonly reason: HandOverReason; readonly at: number }
  | { readonly type: "resume"; readonly by: Actor; readonly at: number }
  | { readonly type: "looked"; readonly epoch: number; readonly at: number }
  | { readonly type: "tick"; readonly at: number }
  | { readonly type: "stop"; readonly at: number };

/** One trace line per card and per hand-over. Only fixed words and digests, plus the person's own reason. */
export interface PersonTraceLine {
  readonly kind: "card" | "hand_over" | "resume";
  readonly t: number;
  readonly source?: AskSource;
  readonly explanation?: string;
  readonly action?: ActionName;
  readonly viewId?: string;
  readonly stepSha384?: string;
  readonly screenshotSha384?: string;
  readonly answer?: "yes" | "no" | "stale" | "closed" | "no_person" | "timeout" | "handed_over" | "stopped";
  readonly reason?: string;
  readonly handedOverMillis?: number;
}

export interface Transition {
  readonly state: SessionState;
  /** The frozen step to run, exactly once. Only ever set by a person's Yes on a current view. */
  readonly run?: FrozenStep;
  /** Send the provider's acknowledgement for this step. Only ever set together with `run`. */
  readonly acknowledgeProvider?: boolean;
  /** A step refused because its view went stale: look again, then the card is asked again. */
  readonly lookFirst?: boolean;
  readonly trace?: PersonTraceLine;
  /** What the model may be told. Fixed words only: a typed reason never goes back to the model. */
  readonly modelNote?: string;
  /** The event was not allowed in this state and changed nothing. */
  readonly ignored?: string;
}

export interface SessionOptions {
  /** False for unattended runs (MutinyBench): nobody can answer, so an ask ends the session. */
  readonly attended: boolean;
  readonly cardTimeoutMillis: number;
  readonly handOverTimeoutMillis: number;
}

export const DEFAULT_SESSION_OPTIONS: SessionOptions = { attended: true, cardTimeoutMillis: 5 * 60_000, handOverTimeoutMillis: 15 * 60_000 };

export const startSession = (): SessionState => ({ kind: "running", epoch: 0, mustLookFirst: true });

const ended = (reason: EndReason, extra: Omit<Transition, "state"> = {}): Transition => ({ state: { kind: "ended", reason }, ...extra });
const cardLine = (card: CardShown, t: number, answer: PersonTraceLine["answer"], reason?: string): PersonTraceLine => ({
  kind: "card", t, source: card.source, explanation: card.explanation, action: card.step.action, viewId: card.step.viewId,
  stepSha384: card.step.digest, screenshotSha384: card.screenshotSha384, answer, ...(reason ? { reason } : {}),
});

function timedOut(state: SessionState, options: SessionOptions, at: number): Transition | null {
  if (state.kind === "asking" && at - state.openedAt >= options.cardTimeoutMillis) {
    return ended("card_timeout", { trace: cardLine(state.card, at, "timeout"), modelNote: "nobody answered the card in time; the session ended" });
  }
  if (state.kind === "handed_over" && at - state.since >= options.handOverTimeoutMillis) {
    return ended("hand_over_timeout", { trace: { kind: "resume", t: at, answer: "timeout", handedOverMillis: at - state.since }, modelNote: "the hand-over ran out of time; the session ended" });
  }
  return null;
}

/** The session's state machine: running, asking, handed over, ended. Pure: the caller owns the clock and the screen. */
export function advanceSession(state: SessionState, event: SessionEvent, options: SessionOptions = DEFAULT_SESSION_OPTIONS): Transition {
  if (state.kind === "ended") return { state, ignored: "the session has ended" };
  const late = timedOut(state, options, event.at);
  if (late) return late;
  if (event.type === "stop") {
    return ended("stopped", state.kind === "asking" ? { trace: cardLine(state.card, event.at, "stopped") } : {});
  }
  if (event.type === "tick") return { state };

  if (event.type === "hand_over") {
    if (state.kind === "handed_over") return { state, ignored: "the screen is already handed over" };
    const next: SessionState = { kind: "handed_over", epoch: state.epoch, reason: event.reason, since: event.at };
    return {
      state: next,
      trace: { kind: "hand_over", t: event.at, reason: event.reason, ...(state.kind === "asking" ? { stepSha384: state.card.step.digest, answer: "handed_over" as const } : {}) },
      modelNote: "the person has the screen",
    };
  }

  switch (state.kind) {
    case "running": {
      if (event.type === "looked") return event.epoch === state.epoch ? { state: { ...state, mustLookFirst: false } } : { state, ignored: "that look is from before the hand-over" };
      if (event.type !== "ask") return { state, ignored: `${event.type} is not expected while running` };
      if (!options.attended) {
        return ended("needs_person", { trace: cardLine(event.card, event.at, "no_person"), modelNote: "this step needs a person and nobody is here; the session ended" });
      }
      return { state: { kind: "asking", epoch: state.epoch, card: event.card, openedAt: event.at } };
    }
    case "asking": {
      if (event.type === "prompt_closed") return ended("prompt_closed", { trace: cardLine(state.card, event.at, "closed"), modelNote: "the card closed without an answer; the step did not run and the session ended" });
      if (event.type !== "answer") return { state, ignored: `${event.type} is not expected while a card is open` };
      if (event.by !== "person") return { state, ignored: "only a person can answer the card" };
      if (event.answer === "no") {
        return ended("said_no", { trace: cardLine(state.card, event.at, "no", event.reason?.slice(0, 500)), modelNote: "the person said no; the step did not run and the session ended" });
      }
      const running: SessionState = { kind: "running", epoch: state.epoch, mustLookFirst: !event.viewCurrent };
      if (!event.viewCurrent || !frozenStepIntact(state.card.step)) {
        return { state: { ...running, mustLookFirst: true }, lookFirst: true, trace: cardLine(state.card, event.at, "stale"), modelNote: "the view changed while the card was open; look again" };
      }
      return { state: running, run: state.card.step, acknowledgeProvider: state.card.step.providerFlag !== null, trace: cardLine(state.card, event.at, "yes") };
    }
    case "handed_over": {
      if (event.type !== "resume") return { state, ignored: "nothing is read or sent while the person has the screen" };
      if (event.by !== "person") return { state, ignored: "only the person can resume" };
      return {
        state: { kind: "running", epoch: state.epoch + 1, mustLookFirst: true },
        trace: { kind: "resume", t: event.at, reason: state.reason, handedOverMillis: event.at - state.since },
        modelNote: "the person gave the screen back; every earlier view is stale, so look first",
      };
    }
  }
}

export type AccessKind = "look" | "read" | "input";

/**
 * Whether the driver may take a screenshot, read the page or send input now. Only a running session may; after a
 * resume or a stale card the first step must be a fresh look.
 */
export function mayUseScreen(state: SessionState, kind: AccessKind): { ok: true } | { ok: false; code: "look_first" | "handed_over" | "asking" | "ended"; detail: string } {
  if (state.kind === "handed_over") return { ok: false, code: "handed_over", detail: "the person has the screen" };
  if (state.kind === "asking") return { ok: false, code: "asking", detail: "a card is open" };
  if (state.kind === "ended") return { ok: false, code: "ended", detail: "the session has ended" };
  if (state.mustLookFirst && kind !== "look") return { ok: false, code: "look_first", detail: "look first" };
  return { ok: true };
}

/** A view is usable only in the epoch it was taken in: a resume makes every earlier view stale. */
export const viewIsCurrent = (state: SessionState, viewEpoch: number): boolean => state.kind === "running" && state.epoch === viewEpoch;
