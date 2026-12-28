// SPDX-License-Identifier: Apache-2.0
//
// One-use capture ids (#3449). Every look mints one, bound to the page it saw: the URL, a count of navigations and
// the viewport. An action aimed at a pixel (slice 3) must quote the id it was based on; a used, expired, unknown or
// stale id is refused, so a screen that has changed is never acted on. Slice 1 mints and records ids only.

import { randomBytes } from "node:crypto";
import { refuse, type Refusal } from "./refusal";

export type CaptureId = `cap_${string}`;

export interface CaptureFrame {
  readonly url: string;
  /** Goes up on every main-frame navigation, so the same URL after a reload is a different frame. */
  readonly navigations: number;
  readonly viewport: { readonly width: number; readonly height: number; readonly scale: number };
}

interface Entry {
  readonly frame: CaptureFrame;
  readonly sha384: string;
  readonly expiresAt: number;
  used: boolean;
}

export interface CaptureRegistryOptions {
  readonly ttlMillis?: number;
  /** How many expired ids are remembered, so a late call hears "expired" rather than "not found". */
  readonly rememberExpired?: number;
  readonly now?: () => number;
}

const sameFrame = (a: CaptureFrame, b: CaptureFrame) =>
  a.url === b.url && a.navigations === b.navigations &&
  a.viewport.width === b.viewport.width && a.viewport.height === b.viewport.height && a.viewport.scale === b.viewport.scale;

export class CaptureRegistry {
  private readonly live = new Map<CaptureId, Entry>();
  private readonly expired: CaptureId[] = [];
  private readonly namespace = randomBytes(8).toString("hex");
  private sequence = 0;
  private readonly ttl: number;
  private readonly remember: number;
  private readonly now: () => number;

  constructor(options: CaptureRegistryOptions = {}) {
    this.ttl = options.ttlMillis ?? 60_000;
    this.remember = options.rememberExpired ?? 1024;
    this.now = options.now ?? Date.now;
  }

  mint(frame: CaptureFrame, sha384: string): CaptureId {
    this.sweep();
    this.sequence += 1;
    const id: CaptureId = `cap_${this.namespace}_${this.sequence.toString(16).padStart(8, "0")}`;
    this.live.set(id, { frame, sha384, expiresAt: this.now() + this.ttl, used: false });
    return id;
  }

  /** Uses a capture once. The current frame must match the one the capture saw. */
  consume(id: string, current: CaptureFrame): { ok: true; sha384: string } | Refusal {
    this.sweep();
    const entry = this.live.get(id as CaptureId);
    if (!entry) {
      return this.expired.includes(id as CaptureId)
        ? refuse("capture_expired", "the capture is too old; look again")
        : refuse("capture_not_found", "no such capture; look again");
    }
    if (entry.used) return refuse("capture_used", "each capture can be used once; look again");
    entry.used = true;
    if (!sameFrame(entry.frame, current)) return refuse("capture_stale", "the page changed since the capture; look again");
    return { ok: true, sha384: entry.sha384 };
  }

  private sweep(): void {
    const now = this.now();
    for (const [id, entry] of this.live) {
      if (entry.expiresAt > now) continue;
      this.live.delete(id);
      this.expired.push(id);
    }
    while (this.expired.length > this.remember) this.expired.shift();
  }
}
