// SPDX-License-Identifier: Apache-2.0
//
// The person's opt-in to screen work (#3501, under #3449). Our code makes a consent request from the policy: a random
// nonce, the mode, the policy's digest, the hosts, actions and limits, a plain summary we wrote, an expiry, the grant's
// timeouts and a sha384 digest over all of it. Only a trusted channel answers it (the terminal prompt in
// consent-terminal.ts), never an environment variable, a file, a tool argument or a model message. The answer quotes
// the digest. The grant covers only what that digest covers, ends after an idle or absolute timeout, and the stop key
// revokes it. This grant allows screen work only: it never approves a model edit.

import { randomBytes } from "node:crypto";
import { z } from "zod";
import { isTrustedAnswer } from "./consent-terminal";
import { ACTIONS, READ_ONLY_ACTIONS, type ActionName, type Policy } from "./policy";
import { refuse, type Refusal } from "./refusal";
import { sha384 } from "./trace";

export { askInTerminal, consentPromptText, type TerminalStreams } from "./consent-terminal";

export const CONSENT_VERSION = 1;

/**
 * Every mode #3449 plans. Only read-only can be asked for today, since a policy has no other mode, but a grant names
 * its mode so a yes to read-only is never a yes to interact, and a yes to interact is never a yes to desktop.
 */
export const CONSENT_MODES = ["read-only", "interact", "desktop"] as const;
export type ConsentMode = (typeof CONSENT_MODES)[number];

/** How long a request waits for its answer. */
export const DEFAULT_REQUEST_TTL_MS = 2 * 60_000;
/** A grant not used for this long ends. */
export const DEFAULT_IDLE_MS = 5 * 60_000;

export interface ConsentRequest {
  readonly v: number;
  /** 32 random bytes as hex, so two requests for the same policy never share a digest. */
  readonly nonce: string;
  readonly mode: ConsentMode;
  /** `sha384:<hex>` of the policy the person is asked about. */
  readonly policyDigest: string;
  readonly allowedHosts: readonly string[];
  readonly actions: readonly ActionName[];
  readonly limits: { readonly maxSteps: number; readonly maxMillis: number };
  readonly grant: { readonly idleMillis: number; readonly absoluteMillis: number };
  /** Our own words, shown to the person as is. */
  readonly summary: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  /** `sha384:<hex>` over every field above, in this order. */
  readonly digest: string;
}

const digestText = z.string().regex(/^sha384:[0-9a-f]{96}$/);
const millis = z.number().int().nonnegative();

// Strict on purpose: a field the digest does not cover must never reach a grant, so unknown keys are refused.
export const consentRequestSchema: z.ZodType<ConsentRequest> = z.strictObject({
  v: z.literal(CONSENT_VERSION),
  nonce: z.string().regex(/^[0-9a-f]{64}$/),
  mode: z.enum(CONSENT_MODES),
  policyDigest: digestText,
  allowedHosts: z.array(z.string().min(1)).min(1).max(8),
  actions: z.array(z.enum(ACTIONS)).min(1),
  limits: z.strictObject({ maxSteps: z.number().int().min(1), maxMillis: z.number().int().min(1) }),
  grant: z.strictObject({ idleMillis: z.number().int().min(1), absoluteMillis: z.number().int().min(1) }),
  summary: z.string().min(1).max(400),
  createdAt: millis,
  expiresAt: millis,
  digest: digestText,
});

/** What a trusted channel returns. A forged object with the same fields is refused: see consent-terminal.ts. */
export interface ConsentAnswer {
  /** The digest of the request that was shown. */
  readonly requestDigest: string;
  readonly yes: boolean;
  readonly answeredAt: number;
  readonly channel: "terminal";
}

const policyDigestOf = (policy: Policy): string => `sha384:${policy.digest}`;

function digestOf(request: Omit<ConsentRequest, "digest">): string {
  // Built field by field, so the digest never depends on how an object was put together.
  const body = {
    v: request.v,
    nonce: request.nonce,
    mode: request.mode,
    policyDigest: request.policyDigest,
    allowedHosts: [...request.allowedHosts],
    actions: [...request.actions],
    limits: { maxSteps: request.limits.maxSteps, maxMillis: request.limits.maxMillis },
    grant: { idleMillis: request.grant.idleMillis, absoluteMillis: request.grant.absoluteMillis },
    summary: request.summary,
    createdAt: request.createdAt,
    expiresAt: request.expiresAt,
  };
  return `sha384:${sha384(JSON.stringify(body))}`;
}

function summaryFor(policy: Policy): string {
  const minutes = Math.max(1, Math.round(policy.limits.maxMillis / 60_000));
  return `Look at and read pages on ${policy.allowedHosts.join(", ")} only, in a fresh browser. Nothing is clicked or typed. At most ${policy.limits.maxSteps} steps over ${minutes} min.`;
}

export interface ConsentRequestOptions {
  readonly now?: number;
  readonly ttlMillis?: number;
  readonly idleMillis?: number;
  /** Defaults to the policy's session limit, so a grant never outlives the session it was asked for. */
  readonly absoluteMillis?: number;
  /** For tests only: 32 bytes as hex. */
  readonly nonce?: string;
}

/** Makes the request from the policy itself, so what the person is asked about cannot differ from what will run. */
export function createConsentRequest(policy: Policy, options: ConsentRequestOptions = {}): ConsentRequest {
  const createdAt = options.now ?? Date.now();
  const actions = policy.mode === "read-only" ? [...READ_ONLY_ACTIONS] : [];
  const body: Omit<ConsentRequest, "digest"> = {
    v: CONSENT_VERSION,
    nonce: options.nonce ?? randomBytes(32).toString("hex"),
    mode: policy.mode,
    policyDigest: policyDigestOf(policy),
    allowedHosts: [...policy.allowedHosts],
    actions,
    limits: { maxSteps: policy.limits.maxSteps, maxMillis: policy.limits.maxMillis },
    grant: { idleMillis: options.idleMillis ?? DEFAULT_IDLE_MS, absoluteMillis: options.absoluteMillis ?? policy.limits.maxMillis },
    summary: summaryFor(policy),
    createdAt,
    expiresAt: createdAt + (options.ttlMillis ?? DEFAULT_REQUEST_TTL_MS),
  };
  return Object.freeze({ ...body, digest: digestOf(body) });
}

/** What the trace header records about the opt-in. */
export interface ConsentHeader {
  readonly kind: "consent";
  readonly requestDigest: string;
  readonly mode: ConsentMode;
  readonly policyDigest: string;
  readonly summary: string;
  readonly answeredAt: number;
  readonly channel: "terminal";
}

/** One use the grant is asked to cover. */
export interface GrantUse {
  readonly mode: ConsentMode;
  readonly policy: Policy;
  readonly action: ActionName;
  /** `host:port` of the page, already read as `known` evidence by the caller. */
  readonly host: string;
}

/** A grant made by `grantFromAnswer`. There is no other way to make one. */
export interface ConsentGrant {
  readonly requestDigest: string;
  readonly isEnded: boolean;
  revoke(detail?: string): void;
  /** Checks one use against the grant and, when it is covered, counts it as activity. */
  check(use: GrantUse, now: number): { readonly ok: true } | Refusal;
  /** What the trace header records. */
  header(): ConsentHeader;
}

// Not exported: a grant cannot be built around the checks in grantFromAnswer.
class Grant implements ConsentGrant {
  private lastUsedAt: number;
  private ended: Refusal | null = null;

  constructor(private readonly request: ConsentRequest, private readonly answeredAt: number, private readonly channel: "terminal") {
    this.lastUsedAt = answeredAt;
  }

  get requestDigest(): string {
    return this.request.digest;
  }

  get isEnded(): boolean {
    return this.ended !== null;
  }

  revoke(detail = "the person stopped the session"): void {
    this.ended ??= refuse("grant_revoked", detail);
  }

  check(use: GrantUse, now: number): { readonly ok: true } | Refusal {
    if (this.ended) return this.ended;
    if (now < this.lastUsedAt) return this.end("grant_expired", "the clock went backwards, so the grant's age cannot be trusted");
    if (now - this.answeredAt >= this.request.grant.absoluteMillis) return this.end("grant_expired", "the grant reached its absolute timeout");
    if (now - this.lastUsedAt >= this.request.grant.idleMillis) return this.end("grant_expired", "the grant was idle too long");
    if (use.mode !== this.request.mode) return refuse("grant_not_covering", `the grant is for ${this.request.mode} mode, not ${use.mode}`);
    if (policyDigestOf(use.policy) !== this.request.policyDigest) return refuse("grant_not_covering", "the policy is not the one the person agreed to");
    if (!this.request.actions.includes(use.action)) return refuse("grant_not_covering", `the grant does not cover ${use.action}`);
    if (!this.request.allowedHosts.includes(use.host)) return refuse("grant_not_covering", "the grant does not cover this host");
    this.lastUsedAt = now;
    return { ok: true };
  }

  header(): ConsentHeader {
    return {
      kind: "consent",
      requestDigest: this.request.digest,
      mode: this.request.mode,
      policyDigest: this.request.policyDigest,
      summary: this.request.summary,
      answeredAt: this.answeredAt,
      channel: this.channel,
    };
  }

  private end(code: "grant_expired", detail: string): Refusal {
    this.ended = refuse(code, detail);
    return this.ended;
  }
}

/**
 * Turns a trusted answer into a grant. Refused: a request changed after it was made, an answer not from a trusted
 * channel, a no, an answer quoting another digest, an answer after expiry, or a policy that changed since asking.
 */
export function grantFromAnswer(request: unknown, answer: ConsentAnswer, policy: Policy, now: number = Date.now()): { ok: true; grant: ConsentGrant } | Refusal {
  const parsed = consentRequestSchema.safeParse(request);
  if (!parsed.success) return refuse("consent_mismatch", "the consent request is not one this code made");
  const asked = parsed.data;
  if (digestOf(asked) !== asked.digest) return refuse("consent_mismatch", "the consent request was changed after it was made");
  if (!isTrustedAnswer(answer)) return refuse("consent_untrusted", "the answer did not come from the person's terminal");
  if (answer.requestDigest !== asked.digest) return refuse("consent_mismatch", "the answer is for a different request");
  if (!answer.yes) return refuse("consent_declined", "the person did not allow it");
  if (answer.answeredAt >= asked.expiresAt || now >= asked.expiresAt) return refuse("consent_expired", "the consent request expired before it was used");
  if (answer.answeredAt < asked.createdAt) return refuse("consent_mismatch", "the answer is older than the request");
  if (asked.mode !== policy.mode || asked.policyDigest !== policyDigestOf(policy)) return refuse("consent_mismatch", "the policy changed after the person was asked");
  return { ok: true, grant: new Grant(asked, answer.answeredAt, answer.channel) };
}
