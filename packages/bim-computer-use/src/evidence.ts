// SPDX-License-Identifier: Apache-2.0
//
// Every read the driver makes has three outcomes, never two (#3498). `absent` means the browser answered "no such
// thing". `unknown` means the read failed or cannot be trusted. Policy and checks pass only on positive evidence.

export type Evidence<T> =
  | { readonly state: "known"; readonly value: T }
  | { readonly state: "absent" }
  | { readonly state: "unknown"; readonly reason: string };

export const known = <T>(value: T): Evidence<T> => ({ state: "known", value });
export const absent = <T>(): Evidence<T> => ({ state: "absent" });
export const unknown = <T>(reason: string): Evidence<T> => ({ state: "unknown", reason });

/**
 * The only way to flatten a yes/no read: true only when the browser said yes. There is deliberately no "said no"
 * helper, and `!saidYes(x)` must never be read as "no": it also covers absent and unknown.
 */
export function saidYes(evidence: Evidence<boolean>): boolean {
  return evidence.state === "known" && evidence.value === true;
}

/** Why a look stopped. Only `complete` lets a check claim that something is not there. */
export type StopReason = "complete" | "node_limit" | "depth_limit" | "timeout" | "read_error";
export const STOP_REASONS: readonly StopReason[] = ["complete", "node_limit", "depth_limit", "timeout", "read_error"];

export interface Completeness {
  readonly complete: boolean;
  readonly stopReason: StopReason;
}

/** A check's answer. `unknown` is never a pass. */
export type CheckStatus = "pass" | "fail" | "unknown";
