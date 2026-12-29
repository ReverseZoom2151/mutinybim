// SPDX-License-Identifier: Apache-2.0
//
// Screenshots in the model's history (#3519, first piece). Two pure rules that agent mode (slice 4) runs before every
// model call, so fewer images leave the machine per call:
//
// - `trimScreens(history, n)`: only the last `n` steps that carry an image keep it. Older steps keep their text and
//   get a placeholder naming the view id and the image's sha384 digest. The input is not changed, and the trace is
//   never trimmed: this works on the copy that goes to the model.
// - `shouldSendImage(lastSent, current, flags)`: a new screenshot is skipped only when its digest exactly matches the
//   last one sent for the same window. It is always sent on the first look, after a reset or a window change, when
//   asked, and when either digest is not a well-formed sha384. The accessibility tree is never an input, so
//   "unchanged" can never be inferred from it.
//
// Placeholder and note text is our own words built from ids and digests, never text read from the page.

/** How many steps keep their image when nothing is set. */
export const DEFAULT_SCREEN_IMAGES = 3;
/** The most steps that can keep an image, whatever is set. */
export const MAX_SCREEN_IMAGES = 5;

const SHA384_HEX = /^[0-9a-f]{96}$/;

/** A screenshot as it goes to the model. `data` is opaque here: base64 or bytes, as the endpoint wants it. */
export interface ScreenImage<Data = string> {
  readonly kind: "image";
  readonly viewId: string;
  readonly sha384: string;
  readonly data: Data;
}

/** What stays in an older step once its image is dropped. */
export interface ScreenPlaceholder {
  readonly kind: "placeholder";
  readonly viewId: string;
  readonly sha384: string;
  readonly text: string;
}

/** One step of the history the model sees. `screen` is absent on steps that had no image (a skip note, an action). */
export interface ScreenStep<Data = string> {
  readonly step: number;
  readonly text: string;
  readonly screen?: ScreenImage<Data> | ScreenPlaceholder;
}

export const placeholderText = (step: number, viewId: string, sha384: string): string =>
  `[screenshot from step ${step} not repeated: view ${viewId}, sha384 ${sha384}]`;

function checkKeep(n: number): void {
  if (!Number.isInteger(n) || n < 1 || n > MAX_SCREEN_IMAGES) {
    throw new RangeError(`screen images to keep must be a whole number from 1 to ${MAX_SCREEN_IMAGES}`);
  }
}

/**
 * Returns a copy of `history` in which only the last `n` steps with an image keep it (default 3, from 1 up to
 * `MAX_SCREEN_IMAGES`). Text, step numbers, order and existing placeholders are kept as they are.
 */
export function trimScreens<Data>(history: readonly ScreenStep<Data>[], n: number = DEFAULT_SCREEN_IMAGES): ScreenStep<Data>[] {
  checkKeep(n);
  let kept = 0;
  const out: ScreenStep<Data>[] = [];
  for (const entry of [...history].reverse()) {
    const screen = entry.screen;
    if (screen?.kind !== "image" || kept < n) {
      if (screen?.kind === "image") kept += 1;
      out.push(entry);
      continue;
    }
    const placeholder: ScreenPlaceholder = {
      kind: "placeholder", viewId: screen.viewId, sha384: screen.sha384, text: placeholderText(entry.step, screen.viewId, screen.sha384),
    };
    out.push({ step: entry.step, text: entry.text, screen: placeholder });
  }
  return out.reverse();
}

/** The last screenshot the model was actually sent. Reads the model did not see never become this. */
export interface SentImage {
  readonly windowId: string;
  readonly sha384: string;
  readonly step: number;
}

/** A new look's screenshot. Only these fields are read; a tree or anything else on the object is ignored. */
export interface CurrentImage {
  readonly windowId: string;
  readonly sha384: string;
  readonly step: number;
}

export interface SendImageFlags {
  /** The person or the agent asked to see the screen. */
  readonly requested?: boolean;
  /** The session or the view was reset since the last image was sent. */
  readonly reset?: boolean;
}

export const SEND_REASONS = ["first_look", "reset", "requested", "window_changed", "digest_unreadable", "changed"] as const;
export type SendReason = (typeof SEND_REASONS)[number];

export type SendDecision =
  | { readonly send: true; readonly reason: SendReason; readonly next: SentImage }
  | { readonly send: false; readonly reason: "unchanged"; readonly note: string; readonly next: SentImage };

export const unchangedNote = (step: number): string => `[screen unchanged since step ${step}]`;

/**
 * Decides whether a new screenshot goes to the model. `next` is what the caller keeps as `lastSent`: the new image
 * when it is sent, the old one when it is skipped, so a skipped look never moves the base.
 */
export function shouldSendImage(lastSent: SentImage | null, current: CurrentImage, flags: SendImageFlags = {}): SendDecision {
  const sent = (reason: SendReason): SendDecision => ({
    send: true, reason, next: { windowId: current.windowId, sha384: current.sha384, step: current.step },
  });
  if (lastSent === null) return sent("first_look");
  if (flags.reset === true) return sent("reset");
  if (flags.requested === true) return sent("requested");
  if (lastSent.windowId !== current.windowId) return sent("window_changed");
  if (!SHA384_HEX.test(lastSent.sha384) || !SHA384_HEX.test(current.sha384)) return sent("digest_unreadable");
  if (lastSent.sha384 !== current.sha384) return sent("changed");
  return { send: false, reason: "unchanged", note: unchangedNote(lastSent.step), next: lastSent };
}
