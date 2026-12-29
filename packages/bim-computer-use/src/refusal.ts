// SPDX-License-Identifier: Apache-2.0
//
// One refusal shape for every part of the package (#3449). `effect` says what reached the browser: in this slice
// every refusal happens before anything is sent, so it is always `nothing_sent`.

export const REFUSAL_CODES = [
  "mode_forbids_action",
  "unknown_action",
  "evidence_unknown",
  "host_not_allowed",
  "host_not_loopback",
  "scheme_not_allowed",
  "credentials_in_url",
  "bad_url",
  "bad_policy",
  "download_refused",
  "new_window_refused",
  "dialog_refused",
  "certificate_error",
  "navigation_error",
  "step_limit",
  "time_limit",
  "capture_not_found",
  "capture_used",
  "capture_expired",
  "capture_stale",
  "method_not_allowed",
  "folder_not_private",
  "budget_exceeded",
  "blob_missing",
  "digest_mismatch",
  "launch_flag_forbidden",
  // The loop rules (#3504): input waits for a fresh look, and a stopped run goes back to the person.
  "look_first",
  "repeat_without_look",
  "needs_person",
] as const;

export type RefusalCode = (typeof REFUSAL_CODES)[number];

export type Effect = "nothing_sent" | "sent_and_failed" | "sent_may_have_worked";

export interface Refusal {
  readonly ok: false;
  readonly code: RefusalCode;
  readonly effect: Effect;
  /** Our own words, never text read from the page. */
  readonly detail: string;
}

export const refuse = (code: RefusalCode, detail: string, effect: Effect = "nothing_sent"): Refusal => ({ ok: false, code, effect, detail });

export class RefusedError extends Error {
  constructor(readonly refusal: Refusal) {
    super(`${refusal.code}: ${refusal.detail}`);
    this.name = "RefusedError";
  }
}
