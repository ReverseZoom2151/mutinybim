// SPDX-License-Identifier: Apache-2.0
//
// Held input is owned by the session that pressed it (#3506). A session that holds Shift for a multi-select or a mouse
// button for a drag can be stopped at any moment; when it is, exactly what it holds must come back up, so the
// person's next click does what they meant. This ledger is the pure bookkeeping for that, kept apart from any driver:
// it records each key and button a session holds, says what to release when the session ends for any reason, and
// refuses input that would mix with input that is still down.
//
// - While one session holds anything, every other session's input is refused (`input_held`).
// - While a session holds a key, its own typing and chords are refused until release; a click (Shift+click) is not.
// - Releasing something not held, or releasing twice, is harmless and sends nothing.
// - The stop key puts the person in control: every session's held input is released and every later action is
//   refused with `person_in_control` until the person resumes on purpose.
//
// The ledger lives in memory. If the process is killed, release cannot be promised; a later slice records held input
// where the next session can find and release it.

import { refuse, type Refusal } from "./refusal";

export type MouseButton = "left" | "middle" | "right";
export const MOUSE_BUTTONS: readonly MouseButton[] = ["left", "middle", "right"];

/** A key is named as the DevTools `key` value (`Shift`, `Control`, `a`); a button by its DevTools name. */
export type HeldInput = { readonly kind: "key"; readonly key: string } | { readonly kind: "button"; readonly button: MouseButton };

/** Every way a session's input can end. Each one releases exactly what the session holds. */
export const RELEASE_REASONS = ["stop", "takeover", "session_end", "limit", "refusal", "error", "shutdown"] as const;
export type ReleaseReason = (typeof RELEASE_REASONS)[number];

/** The kinds of input a driver sends. `press` holds one key or button; letting go is never refused, see `release`. */
export type DispatchKind = "press" | "click" | "move" | "scroll" | "type" | "chord";

export interface ReleasePlan {
  readonly session: string;
  readonly reason: ReleaseReason;
  /** What the driver must send up, last pressed first, so a Shift+drag lets go of the button before Shift. */
  readonly release: readonly HeldInput[];
  /** Held by this session but now held by the person too: left alone, so their own press is not undone. */
  readonly skipped: readonly HeldInput[];
}

export type LedgerResult = { readonly ok: true } | Refusal;

const MAX_KEY_NAME = 32;
const MAX_HELD = 8;

const slot = (input: HeldInput): string => (input.kind === "key" ? `key:${input.key}` : `button:${input.button}`);

function checkInput(input: unknown): HeldInput | Refusal {
  if (typeof input !== "object" || input === null) return refuse("unknown_action", "held input must be a key or a mouse button");
  const value = input as { kind?: unknown; key?: unknown; button?: unknown };
  if (value.kind === "key" && typeof value.key === "string" && value.key.length > 0 && value.key.length <= MAX_KEY_NAME && Object.keys(value).length === 2) {
    return { kind: "key", key: value.key };
  }
  if (value.kind === "button" && MOUSE_BUTTONS.includes(value.button as MouseButton) && Object.keys(value).length === 2) {
    return { kind: "button", button: value.button as MouseButton };
  }
  return refuse("unknown_action", "held input must be a key or a mouse button");
}

const isRefusal = (value: HeldInput | Refusal): value is Refusal => "ok" in value && value.ok === false;

export class HeldInputLedger {
  /** session -> slot -> input, in press order. */
  private readonly held = new Map<string, Map<string, HeldInput>>();
  private personInControl = false;

  /** True after the stop key (or, later, a takeover) until the person resumes. */
  get inControlOfPerson(): boolean {
    return this.personInControl;
  }

  /** What a session holds now, in press order. */
  heldBy(session: string): readonly HeldInput[] {
    return [...(this.held.get(session)?.values() ?? [])];
  }

  /** The session holding any input, if one does. At most one can, since others are refused while it holds. */
  holder(): string | undefined {
    for (const [session, inputs] of this.held) if (inputs.size > 0) return session;
    return undefined;
  }

  /** Checked before the driver sends any input for `session`. Nothing is recorded. */
  checkDispatch(session: string, kind: DispatchKind): LedgerResult {
    if (this.personInControl) return refuse("person_in_control", "the person stopped the agent; input waits until they resume");
    const holder = this.holder();
    if (holder !== undefined && holder !== session) return refuse("input_held", "another session holds a key or button; its input must be released first");
    if ((kind === "type" || kind === "chord") && this.heldBy(session).some((input) => input.kind === "key")) {
      return refuse("input_held", `this session holds a key, so ${kind === "type" ? "typing" : "a chord"} waits until it is released`);
    }
    return { ok: true };
  }

  /** Records a key or button going down. Call before sending it; a refusal means nothing may be sent. */
  press(session: string, input: unknown): LedgerResult {
    const checked = checkInput(input);
    if (isRefusal(checked)) return checked;
    const allowed = this.checkDispatch(session, "press");
    if (!allowed.ok) return allowed;
    const inputs = this.held.get(session) ?? new Map<string, HeldInput>();
    const key = slot(checked);
    if (!inputs.has(key) && inputs.size >= MAX_HELD) return refuse("input_held", `a session can hold at most ${MAX_HELD} keys and buttons at once`);
    inputs.set(key, checked);
    this.held.set(session, inputs);
    return { ok: true };
  }

  /**
   * Records one key or button coming up. `send` is false when the session did not hold it (never pressed, already
   * released, or held by another session): the driver sends nothing, so a double release is harmless.
   */
  release(session: string, input: unknown): { readonly ok: true; readonly send: boolean } | Refusal {
    const checked = checkInput(input);
    if (isRefusal(checked)) return checked;
    const inputs = this.held.get(session);
    const send = inputs?.delete(slot(checked)) ?? false;
    if (inputs?.size === 0) this.held.delete(session);
    return { ok: true, send };
  }

  /**
   * Ends a session's hold for any reason: stop, takeover, session end, a limit, a refusal that ends the session, an
   * error or runner shutdown. Returns exactly what it held, last pressed first, minus anything `personHolds` says
   * the person is holding now. The session holds nothing afterwards; a second call returns an empty plan.
   */
  releaseAll(session: string, reason: ReleaseReason, personHolds: (input: HeldInput) => boolean = () => false): ReleasePlan {
    const inputs = [...(this.held.get(session)?.values() ?? [])].reverse();
    this.held.delete(session);
    const release: HeldInput[] = [];
    const skipped: HeldInput[] = [];
    for (const input of inputs) (personHolds(input) ? skipped : release).push(input);
    return { session, reason, release, skipped };
  }

  /**
   * The person pressed the stop key. Every session's held input is released and every later action is refused with
   * `person_in_control` until `resume`. Pressing it again releases nothing more.
   */
  stopKey(personHolds?: (input: HeldInput) => boolean): readonly ReleasePlan[] {
    this.personInControl = true;
    return [...this.held.keys()].map((session) => this.releaseAll(session, "stop", personHolds));
  }

  /**
   * The person hands control back on purpose. Only the person's own action may call this; the agent has no way to.
   * How long they must be idle first is still open in #3506, so this slice sets no wait.
   */
  resume(): void {
    this.personInControl = false;
  }
}
