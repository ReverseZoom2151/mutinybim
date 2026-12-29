// SPDX-License-Identifier: Apache-2.0
//
// Views, spent only on send (#3505). A look returns a view id for one target: one browser page or one desktop
// process. Each target keeps a counter. An action quotes its view id, and the driver checks the whole request
// (known verb, known ref, allowed by policy) before anything changes: a request refused there leaves the view usable.
// Only a request that passes raises the counter, before any input is sent, so a crash mid-send leaves the old view
// stale. Requests on one target run one at a time: a second request on the same view, or any request while one is
// still being sent, is refused. When the send is done the driver looks once and returns the next view with the
// result. Pure bookkeeping: it sends nothing and reads no screen.

import { randomBytes } from "node:crypto";
import { refuse, type Refusal } from "./refusal";

export type ViewId = `view_${string}_${string}`;

const VIEW_ID = /^view_[0-9a-f]{16}_[0-9a-f]{8}$/;
const TARGET_REF = /^(view_[0-9a-f]{16}_[0-9a-f]{8}):([1-9][0-9]{0,5})$/;

export interface ViewTicket<T> {
  readonly target: string;
  /** The target's counter after this send was admitted. */
  readonly counter: number;
  /** Whatever the caller's check returned for the request. */
  readonly value: T;
}

interface ViewEntry {
  readonly target: string;
  readonly counter: number;
  readonly expiresAt: number;
}

interface TargetState {
  counter: number;
  sending: boolean;
}

export interface ViewStoreOptions {
  readonly ttlMillis?: number;
  /** How many expired ids are remembered, so a late call hears "expired" rather than "not found". */
  readonly rememberExpired?: number;
  readonly now?: () => number;
}

export type Checked<T> = { readonly ok: true; readonly value: T } | Refusal;

export class ViewStore {
  private readonly views = new Map<ViewId, ViewEntry>();
  private readonly targets = new Map<string, TargetState>();
  private readonly expired: ViewId[] = [];
  private readonly namespace = randomBytes(8).toString("hex");
  private sequence = 0;
  private readonly ttl: number;
  private readonly remember: number;
  private readonly now: () => number;

  constructor(options: ViewStoreOptions = {}) {
    this.ttl = options.ttlMillis ?? 60_000;
    this.remember = options.rememberExpired ?? 1024;
    this.now = options.now ?? Date.now;
  }

  /** Records a look at `target` and returns its view id. Refused while a send on the target is still running. */
  look(target: string): { ok: true; view: ViewId } | Refusal {
    if (target.length === 0) return refuse("bad_target_ref", "a look needs a target");
    const state = this.targetState(target);
    if (state.sending) return refuse("target_busy", "an action on this target is still being sent; wait for its result");
    return { ok: true, view: this.mint(target, state.counter) };
  }

  /**
   * Admits one request on `view`. The view must be known, fresh and current, and `check` must accept the request;
   * only then does the target's counter rise. Every refusal leaves the store as it was, so a refused request never
   * spends the view.
   */
  begin<T>(view: unknown, check: (target: string) => Checked<T>): { ok: true; ticket: ViewTicket<T> } | Refusal {
    const found = this.current(view);
    if (!found.ok) return found;
    const checked = check(found.entry.target);
    if (!checked.ok) return checked;
    const state = this.targetState(found.entry.target);
    state.counter += 1;
    state.sending = true;
    return { ok: true, ticket: Object.freeze({ target: found.entry.target, counter: state.counter, value: checked.value }) };
  }

  /**
   * Ends the send that `ticket` admitted, whatever its result, and returns the view of the look taken after it. The
   * driver calls it in a `finally`; until then every request on the target is refused as busy.
   */
  finish(ticket: ViewTicket<unknown>): { ok: true; view: ViewId } | Refusal {
    const state = this.targets.get(ticket.target);
    if (!state || !state.sending || state.counter !== ticket.counter) return refuse("capture_stale", "this send was already finished");
    state.sending = false;
    return { ok: true, view: this.mint(ticket.target, state.counter) };
  }

  private current(view: unknown): { ok: true; entry: ViewEntry } | Refusal {
    if (typeof view !== "string" || !VIEW_ID.test(view)) return refuse("view_required", "the action must quote the view id of a look");
    this.sweep();
    const entry = this.views.get(view as ViewId);
    if (!entry) {
      return this.expired.includes(view as ViewId)
        ? refuse("capture_expired", "the view is too old; look again")
        : refuse("capture_not_found", "no such view; look again");
    }
    const state = this.targetState(entry.target);
    if (state.sending) return refuse("target_busy", "an action on this target is still being sent; wait for its result");
    if (state.counter !== entry.counter) return refuse("capture_stale", "another action ran on this target since the view; look again");
    return { ok: true, entry };
  }

  private targetState(target: string): TargetState {
    let state = this.targets.get(target);
    if (!state) {
      state = { counter: 0, sending: false };
      this.targets.set(target, state);
    }
    return state;
  }

  private mint(target: string, counter: number): ViewId {
    this.sweep();
    this.sequence += 1;
    const id: ViewId = `view_${this.namespace}_${this.sequence.toString(16).padStart(8, "0")}`;
    this.views.set(id, { target, counter, expiresAt: this.now() + this.ttl });
    return id;
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.views) {
      if (entry.expiresAt > now) continue;
      this.views.delete(id);
      this.expired.push(id);
    }
    while (this.expired.length > this.remember) this.expired.shift();
  }
}

export interface TargetRef {
  readonly view: ViewId;
  /** The element's number within that view's look, from 1. */
  readonly index: number;
}

/** Reads a target ref, `<view id>:<n>`. A bare number, or a ref without its view, is refused. */
export function parseTargetRef(value: unknown): { ok: true; ref: TargetRef } | Refusal {
  if (typeof value !== "string") return refuse("bad_target_ref", "a target is a ref like <view id>:<n>, never a bare number");
  const match = TARGET_REF.exec(value);
  if (!match) return refuse("bad_target_ref", "a target is a ref like <view id>:<n>, never a bare number");
  return { ok: true, ref: { view: match[1] as ViewId, index: Number(match[2]) } };
}

/**
 * The view an action request is based on. A pixel action (one with `x` or `y`) needs `view`; a ref action takes its
 * view from `target`; if both are given they must agree. A request with neither is refused, never run on raw
 * coordinates.
 */
export function viewOfRequest(request: unknown): { ok: true; view: ViewId; ref: TargetRef | null } | Refusal {
  if (typeof request !== "object" || request === null || Array.isArray(request)) return refuse("view_required", "the action must quote the view id of a look");
  const { view, target } = request as { view?: unknown; target?: unknown };
  let ref: TargetRef | null = null;
  if (target !== undefined) {
    const parsed = parseTargetRef(target);
    if (!parsed.ok) return parsed;
    ref = parsed.ref;
  }
  if (view === undefined) {
    if (ref) return { ok: true, view: ref.view, ref };
    return refuse("view_required", "the action must quote the view id of a look");
  }
  if (typeof view !== "string" || !VIEW_ID.test(view)) return refuse("view_required", "the action must quote the view id of a look");
  if (ref && ref.view !== view) return refuse("bad_target_ref", "the target belongs to a different view");
  return { ok: true, view: view as ViewId, ref };
}
