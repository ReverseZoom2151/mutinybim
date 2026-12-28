// SPDX-License-Identifier: Apache-2.0
//
// The policy is checked before every action, by this code, never by a model (#3449). The mode is fixed when the
// policy is made and cannot change. Slice 1 has one mode, read-only: look and read. Anything the policy does not
// recognise, and any evidence it cannot confirm, is a refusal (#3498).

import { createHash } from "node:crypto";
import { z } from "zod";
import { type Evidence } from "./evidence";
import { normalizeAllowedHost } from "./guards";
import { refuse, type Refusal } from "./refusal";

/** The full action set planned in #3449. Only `look` and `read` are allowed in read-only mode. */
export const ACTIONS = ["look", "read", "click", "type", "key", "scroll", "wait"] as const;
export type ActionName = (typeof ACTIONS)[number];
export const READ_ONLY_ACTIONS: readonly ActionName[] = ["look", "read"];

export type Mode = "read-only";

export interface PolicyLimits {
  /** Most actions in one session. */
  readonly maxSteps: number;
  /** Longest session, in milliseconds. */
  readonly maxMillis: number;
}

export interface PolicyInput {
  readonly mode: Mode;
  readonly allowedHosts: readonly string[];
  readonly limits: PolicyLimits;
}

const policyInput = z.strictObject({
  mode: z.literal("read-only"),
  allowedHosts: z.array(z.string()).min(1).max(8),
  limits: z.strictObject({
    maxSteps: z.number().int().min(1).max(500),
    maxMillis: z.number().int().min(1_000).max(30 * 60_000),
  }),
});

export interface Policy extends PolicyInput {
  /** sha384 of the policy as written, recorded in the trace so a run says which rules it ran under. */
  readonly digest: string;
}

export const DEFAULT_LIMITS: PolicyLimits = { maxSteps: 60, maxMillis: 10 * 60_000 };

/** Builds a frozen policy. Unknown keys, a non-loopback host or a mode other than read-only are refused. */
export function createPolicy(input: unknown): { ok: true; policy: Policy } | Refusal {
  const parsed = policyInput.safeParse(input);
  if (!parsed.success) {
    const modeIssue = parsed.error.issues.some((issue) => issue.path[0] === "mode");
    return refuse(modeIssue ? "mode_forbids_action" : "bad_policy", modeIssue ? "only the read-only mode exists in this slice" : "the policy has unknown or missing fields");
  }
  const hosts: string[] = [];
  for (const entry of parsed.data.allowedHosts) {
    const host = normalizeAllowedHost(entry);
    if (!host.ok) return host;
    hosts.push(host.host);
  }
  const body = { mode: parsed.data.mode, allowedHosts: [...new Set(hosts)].sort(), limits: { ...parsed.data.limits } };
  const digest = createHash("sha384").update(JSON.stringify(body)).digest("hex");
  return { ok: true, policy: Object.freeze({ ...body, allowedHosts: Object.freeze(body.allowedHosts), limits: Object.freeze(body.limits), digest }) };
}

export interface SessionClock {
  readonly steps: number;
  readonly startedAt: number;
  readonly now: number;
}

export interface ActionRequest {
  /** Anything a caller sends; only a name on the list is treated as an action. */
  readonly action: unknown;
  /**
   * The `host:port` of the page the action is for, read from a place page script cannot fake (an isolated world,
   * matched against the DevTools frame URL). Anything but `known` refuses.
   */
  readonly pageHost: Evidence<string>;
}

export type Decision = { readonly ok: true; readonly action: ActionName } | Refusal;

const isAction = (value: unknown): value is ActionName => typeof value === "string" && (ACTIONS as readonly string[]).includes(value);

export function checkAction(policy: Policy, clock: SessionClock, request: ActionRequest): Decision {
  if (!isAction(request.action)) return refuse("unknown_action", "the action is not one the policy knows");
  if (!READ_ONLY_ACTIONS.includes(request.action)) return refuse("mode_forbids_action", `${request.action} is not allowed in read-only mode`);
  if (clock.steps >= policy.limits.maxSteps) return refuse("step_limit", "the session reached its step limit");
  if (clock.now - clock.startedAt >= policy.limits.maxMillis) return refuse("time_limit", "the session reached its time limit");
  const host = request.pageHost;
  if (host.state !== "known") return refuse("evidence_unknown", host.state === "absent" ? "the page has no origin" : `the page's origin could not be read (${host.reason})`);
  if (!policy.allowedHosts.includes(host.value)) return refuse("host_not_allowed", "the page is not on an allowed host");
  return { ok: true, action: request.action };
}
