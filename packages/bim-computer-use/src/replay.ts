// SPDX-License-Identifier: Apache-2.0
//
// Policy replay (#3520): read saved traces back and ask the current policy to decide every recorded step again,
// offline. No screen, no driver, no model: only the session manifest, the action, the recorded target facts and the
// recorded time, on a test clock. A step the current policy would now allow but that was refused is a loosening and
// is flagged; a step it would now refuse but that was allowed is a tightening and is listed for review.
//
// Traces are outside data. Each policy and decision line is checked once here with a schema; a line that does not
// match is reported as not replayed, never guessed at.

import { z } from "zod";
import { absent, known, unknown, type Evidence } from "./evidence";
import { checkAction, createPolicy, type Decision, type Policy, type SessionClock } from "./policy";
import { readTrace, TRACE_VERSION, type TraceLine } from "./trace";

export const REPLAY_VERSION = 1;

/** The marker slice 2 of #3449 plans for approval controls. A loosening on such a target is called out by name. */
export const APPROVAL_MARKER = "approval";

/**
 * The page host as the policy saw it. Stored under `host`, not `value`: the trace redacts any field named like text.
 */
export type RecordedHost =
  | { readonly state: "known"; readonly host: string }
  | { readonly state: "absent" }
  | { readonly state: "unknown"; readonly reason: string };

/** Target facts a later rule may need to decide again without the screen. Open strings, so new kinds still parse. */
export interface TargetFacts {
  readonly role?: string;
  readonly marker?: string;
  readonly app?: string;
}

export type RecordedDecision = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** One `decision` line: everything `checkAction` was given, and what it answered. A type, so it is a trace record. */
export type DecisionLine = {
  readonly kind: "decision";
  readonly action: string;
  readonly steps: number;
  /** Milliseconds since the session started, as the policy's clock read it. */
  readonly elapsedMs: number;
  readonly pageHost: RecordedHost;
  readonly target?: TargetFacts;
  readonly decision: RecordedDecision;
};

/** One `policy` line: the session manifest, so the current code can rebuild it. */
export type PolicyLine = {
  readonly kind: "policy";
  readonly mode: string;
  readonly allowedHosts: readonly string[];
  readonly limits: { readonly maxSteps: number; readonly maxMillis: number };
  readonly digest: string;
};

const shortText = z.string().max(128);
const recordedHost: z.ZodType<RecordedHost> = z.discriminatedUnion("state", [
  z.looseObject({ state: z.literal("known"), host: shortText }),
  z.looseObject({ state: z.literal("absent") }),
  z.looseObject({ state: z.literal("unknown"), reason: shortText }),
]);
const targetFacts: z.ZodType<TargetFacts> = z.looseObject({ role: shortText.optional(), marker: shortText.optional(), app: shortText.optional() });
const recordedDecision: z.ZodType<RecordedDecision> = z.union([
  z.looseObject({ ok: z.literal(true) }),
  z.looseObject({ ok: z.literal(false), code: shortText }),
]);
const decisionLine: z.ZodType<DecisionLine> = z.looseObject({
  kind: z.literal("decision"),
  action: shortText,
  steps: z.number().int().nonnegative(),
  elapsedMs: z.number().nonnegative(),
  pageHost: recordedHost,
  target: targetFacts.optional(),
  decision: recordedDecision,
});
const policyLine: z.ZodType<PolicyLine> = z.looseObject({
  kind: z.literal("policy"),
  mode: shortText,
  allowedHosts: z.array(shortText).max(64),
  limits: z.looseObject({ maxSteps: z.number(), maxMillis: z.number() }),
  digest: shortText,
});

const actionLabel = (action: unknown): string => (typeof action === "string" ? action.slice(0, 32) : "<not a string>");

function recordHost(evidence: Evidence<string>): RecordedHost {
  if (evidence.state === "known") return { state: "known", host: String(evidence.value).slice(0, 128) };
  if (evidence.state === "absent") return { state: "absent" };
  return { state: "unknown", reason: String(evidence.reason ?? "").slice(0, 128) };
}

/** The trace line for one policy check. Writers call this right after `checkAction`. */
export function decisionRecord(action: unknown, clock: SessionClock, pageHost: Evidence<string>, decision: Decision, target?: TargetFacts): DecisionLine {
  return {
    kind: "decision",
    action: actionLabel(action),
    steps: clock.steps,
    elapsedMs: Math.max(0, clock.now - clock.startedAt),
    pageHost: recordHost(pageHost),
    ...(target ? { target } : {}),
    decision: decision.ok ? { ok: true } : { ok: false, code: decision.code },
  };
}

/** The trace line for the session manifest. Writers call this once, before the first decision. */
export function policyRecord(policy: Policy): PolicyLine {
  return { kind: "policy", mode: policy.mode, allowedHosts: [...policy.allowedHosts], limits: { ...policy.limits }, digest: policy.digest };
}

/** One recorded step, as handed to the policy again. */
export interface ReplayStep {
  readonly seq: number;
  readonly action: string;
  readonly pageHost: Evidence<string>;
  readonly target?: TargetFacts;
  /** Time since the previous step the replayed policy allowed (or since the start), on the test clock. */
  readonly idleMs: number;
  readonly recorded: RecordedDecision;
}

/** A policy decision as a pure function of the manifest, the clock and the step. */
export type Decide = (policy: Policy, clock: SessionClock, step: ReplayStep) => Decision;

/** The policy as the code stands today. */
export const currentDecide: Decide = (policy, clock, step) => checkAction(policy, clock, { action: step.action, pageHost: step.pageHost });

export interface ReplayOptions {
  /** Defaults to the current policy. Tests pass a changed rule here to see what it would have done. */
  readonly decide?: Decide;
  /** Moves every step's time by this many milliseconds, to replay past an expiry or a limit. */
  readonly shiftMs?: number;
}

export type Verdict = "allowed" | string;

export interface ReplayChange {
  readonly seq: number;
  readonly action: string;
  /** Time of the step on the test clock, after any shift. */
  readonly elapsedMs: number;
  readonly target?: TargetFacts;
  readonly was: Verdict;
  readonly now: Verdict;
  /** The step was on an approval control: a loosening here would have let an agent act on an approval. */
  readonly approvalControl: boolean;
}

export type ReplayOutcome = "same" | "changed" | "loosened" | "incomplete";

export interface ReplayReport {
  readonly version: number;
  readonly policy: { readonly recordedDigest: string | null; readonly currentDigest: string | null; readonly digestMatches: boolean };
  readonly steps: number;
  readonly same: number;
  /** Refused when it ran, allowed now. Flagged. */
  readonly loosened: ReplayChange[];
  /** Allowed when it ran, refused now. Listed for review. */
  readonly tightened: ReplayChange[];
  /** Refused both times, for a different reason. */
  readonly reasonChanged: ReplayChange[];
  readonly notReplayed: Array<{ readonly seq: number | null; readonly why: string }>;
  readonly outcome: ReplayOutcome;
}

const verdictOf = (decision: RecordedDecision | Decision): Verdict => (decision.ok ? "allowed" : decision.code);

function evidenceOf(host: RecordedHost): Evidence<string> {
  if (host.state === "known") return known(host.host);
  if (host.state === "absent") return absent();
  return unknown(host.reason);
}

/** Replays trace lines that were already read and envelope-checked. Pure: same lines and options, same report. */
export function replayTraceLines(lines: readonly TraceLine[], options: ReplayOptions = {}): ReplayReport {
  const decide = options.decide ?? currentDecide;
  const shift = options.shiftMs ?? 0;
  const notReplayed: Array<{ seq: number | null; why: string }> = [];
  const loosened: ReplayChange[] = [];
  const tightened: ReplayChange[] = [];
  const reasonChanged: ReplayChange[] = [];
  let recordedDigest: string | null = null;
  let current: { ok: true; policy: Policy } | { ok: false; code: string } | null = null;
  let steps = 0;
  let same = 0;
  let lastAllowedAt = 0;

  for (const line of lines) {
    if (line.v !== TRACE_VERSION) {
      notReplayed.push({ seq: line.seq, why: `trace version ${line.v} is not one this replay reads` });
      continue;
    }
    if (line.kind === "policy") {
      const parsed = policyLine.safeParse(line);
      if (!parsed.success) {
        notReplayed.push({ seq: line.seq, why: "the policy line does not match its schema" });
        continue;
      }
      if (current) {
        notReplayed.push({ seq: line.seq, why: "a second policy line; the mode is fixed for a session" });
        continue;
      }
      recordedDigest = parsed.data.digest;
      const { mode, allowedHosts, limits } = parsed.data;
      const rebuilt = createPolicy({ mode, allowedHosts, limits: { maxSteps: limits.maxSteps, maxMillis: limits.maxMillis } });
      current = rebuilt.ok ? rebuilt : { ok: false, code: rebuilt.code };
      continue;
    }
    if (line.kind !== "decision") continue;
    const parsed = decisionLine.safeParse(line);
    if (!parsed.success) {
      notReplayed.push({ seq: line.seq, why: "the decision line does not match its schema" });
      continue;
    }
    if (!current) {
      notReplayed.push({ seq: line.seq, why: "a decision before any policy line" });
      continue;
    }
    const step = parsed.data;
    const elapsedMs = Math.max(0, step.elapsedMs + shift);
    const replayStep: ReplayStep = {
      seq: line.seq,
      action: step.action,
      pageHost: evidenceOf(step.pageHost),
      ...(step.target ? { target: step.target } : {}),
      idleMs: Math.max(0, elapsedMs - lastAllowedAt),
      recorded: step.decision,
    };
    const now: Verdict = current.ok ? verdictOf(decide(current.policy, { steps: step.steps, startedAt: 0, now: elapsedMs }, replayStep)) : current.code;
    const was = verdictOf(step.decision);
    steps += 1;
    if (now === "allowed") lastAllowedAt = elapsedMs;
    if (now === was) {
      same += 1;
      continue;
    }
    const change: ReplayChange = {
      seq: line.seq, action: step.action, elapsedMs, ...(step.target ? { target: step.target } : {}), was, now,
      approvalControl: step.target?.marker === APPROVAL_MARKER,
    };
    if (now === "allowed") loosened.push(change);
    else if (was === "allowed") tightened.push(change);
    else reasonChanged.push(change);
  }

  if (!current && steps === 0 && !notReplayed.length) notReplayed.push({ seq: null, why: "the trace has no policy line, so nothing can be decided again" });
  if (current && steps === 0) notReplayed.push({ seq: null, why: "the trace records no policy decisions" });
  const currentDigest = current?.ok ? current.policy.digest : null;
  const outcome: ReplayOutcome = loosened.length ? "loosened"
    : notReplayed.length ? "incomplete"
      : tightened.length || reasonChanged.length ? "changed" : "same";
  return {
    version: REPLAY_VERSION,
    policy: { recordedDigest, currentDigest, digestMatches: recordedDigest !== null && recordedDigest === currentDigest },
    steps, same, loosened, tightened, reasonChanged, notReplayed, outcome,
  };
}

/** Reads one trace folder and replays it. Bad and torn lines are counted as not replayed. */
export function replayTraceDir(dir: string, options: ReplayOptions = {}): ReplayReport {
  const read = readTrace(dir);
  const report = replayTraceLines(read.lines, options);
  const extra: Array<{ seq: number | null; why: string }> = [];
  if (read.badLines) extra.push({ seq: null, why: `${read.badLines} line(s) were not trace lines` });
  if (read.tornLastLine) extra.push({ seq: null, why: "the last line was cut short" });
  if (!extra.length) return report;
  return { ...report, notReplayed: [...report.notReplayed, ...extra], outcome: report.outcome === "loosened" ? "loosened" : "incomplete" };
}

/** Exit codes for the dev command: 0 same or only listed tightenings, 1 a loosening, 2 not everything replayed. */
export const replayExitCode = (outcome: ReplayOutcome): number => ({ same: 0, changed: 0, loosened: 1, incomplete: 2 })[outcome];
