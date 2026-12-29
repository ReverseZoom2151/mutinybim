// SPDX-License-Identifier: Apache-2.0
//
// The expected change of a step (#3515). A step that should change the screen names the change it expects, and the
// driver reads that condition once before it sends anything (the baseline), then polls after. Only "false before,
// true after" proves the step did something. A condition that was already true proves nothing, so it never counts as
// confirmed. This module is pure: it reads accessibility trees it is given and never sends input, mints a capture id
// or takes the agent's look. Input verbs (slice 3) and the standalone `wait` verb use it; slice 1 has neither.

import { z } from "zod";
import { known, unknown, type Evidence } from "./evidence";
import { type AxNode, type AxTree } from "./cdp/browser";
import { refuse, type Refusal } from "./refusal";

/** A control named by its accessibility role, its accessible name, or both. */
export interface ElementTarget {
  readonly role?: string;
  readonly name?: string;
}

/**
 * The closed set of conditions. Text and elements are matched against the accessibility tree; `within` scopes a
 * condition to the one control or region it names. Absence is written only as `gone`, so there is one way to say it,
 * and `gone` is met only on a complete look.
 */
export type Condition =
  | { readonly text: string; readonly within?: ElementTarget }
  | { readonly element: ElementTarget; readonly within?: ElementTarget }
  | { readonly gone: { readonly text: string } | { readonly element: ElementTarget }; readonly within?: ElementTarget }
  | { readonly dialog: "opened" | "closed" };

export interface Expectation {
  readonly condition: Condition;
  readonly timeoutMs: number;
}

/** Wait bounds, in milliseconds. Every wait also counts against the session's time limit. */
export const MIN_TIMEOUT_MS = 1;
export const MAX_TIMEOUT_MS = 120_000;
export const DEFAULT_INTERVAL_MS = 100;

const words = z.string().min(1).max(200).refine((value) => value.trim().length > 0, "blank");
const elementTarget: z.ZodType<ElementTarget> = z.strictObject({ role: z.string().min(1).max(64).optional(), name: words.optional() })
  .refine((target) => target.role !== undefined || target.name !== undefined, "an element needs a role or a name");
const condition: z.ZodType<Condition> = z.union([
  z.strictObject({ text: words, within: elementTarget.optional() }),
  z.strictObject({ element: elementTarget, within: elementTarget.optional() }),
  z.strictObject({ gone: z.union([z.strictObject({ text: words }), z.strictObject({ element: elementTarget })]), within: elementTarget.optional() }),
  z.strictObject({ dialog: z.enum(["opened", "closed"]) }),
]);
const expectation: z.ZodType<Expectation> = z.strictObject({
  condition,
  timeoutMs: z.number().int().min(MIN_TIMEOUT_MS).max(MAX_TIMEOUT_MS),
});

/** Checks an expectation from a caller. Unknown keys, an unknown kind of condition or an unbounded wait are refused. */
export function parseExpectation(input: unknown): { ok: true; expectation: Expectation } | Refusal {
  const parsed = expectation.safeParse(input);
  return parsed.success
    ? { ok: true, expectation: parsed.data }
    : refuse("bad_condition", `the expected change is not one of the known conditions, or its wait is outside ${MIN_TIMEOUT_MS} to ${MAX_TIMEOUT_MS} ms`);
}

const normal = (value: string) => value.replace(/\s+/g, " ").trim();
const DIALOG_ROLES = new Set(["dialog", "alertdialog"]);

/** A field the browser sent: missing, readable text, or something else (unreadable). */
type Field = { readonly state: "missing" } | { readonly state: "text"; readonly value: string } | { readonly state: "unreadable" };
function field(holder: { value?: unknown } | undefined): Field {
  if (holder === undefined || holder.value === undefined) return { state: "missing" };
  return typeof holder.value === "string" ? { state: "text", value: normal(holder.value) } : { state: "unreadable" };
}

/** Whether one node matches a target: yes, no, or cannot tell because a field it needs could not be read. */
function matches(node: AxNode, target: { readonly text: string } | ElementTarget): boolean | "unreadable" {
  if ("text" in target) {
    const name = field(node.name);
    if (name.state === "unreadable") return "unreadable";
    return name.state === "text" && name.value.includes(normal(target.text));
  }
  let unreadable = false;
  if (target.role !== undefined) {
    const role = field(node.role);
    if (role.state === "unreadable") unreadable = true;
    else if (role.state !== "text" || role.value.toLowerCase() !== target.role.trim().toLowerCase()) return false;
  }
  if (target.name !== undefined) {
    const name = field(node.name);
    if (name.state === "unreadable") unreadable = true;
    else if (name.state !== "text" || name.value !== normal(target.name)) return false;
  }
  return unreadable ? "unreadable" : true;
}

/** The nodes a condition looks at: the whole tree, or the one region `within` names and everything under it. */
function region(tree: AxTree, within: ElementTarget | undefined): { nodes: readonly AxNode[]; whole: boolean } | { why: string; none?: true } {
  const shown = tree.nodes.filter((node) => node.ignored !== true);
  if (within === undefined) return { nodes: shown, whole: tree.complete };
  if (!tree.complete) return { why: "the look was cut short, so its scope may match a region it did not see" };
  const hits = shown.map((node) => matches(node, within));
  if (hits.includes("unreadable")) return { why: "a field of the region it is scoped to could not be read" };
  const roots = shown.filter((_, index) => hits[index] === true);
  const [root, ...others] = roots;
  if (!root) return { why: "the region it is scoped to is not on the screen", none: true };
  if (others.length) return { why: "more than one region matches its scope" };
  const byId = new Map(tree.nodes.map((node) => [node.nodeId, node]));
  const seen = new Set<string>();
  const inside: AxNode[] = [];
  // Complete so far; a child the tree names but does not hold makes the region partial.
  let whole: boolean = true;
  const queue = [root.nodeId];
  for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const node = byId.get(id);
    if (!node) {
      whole = false;
      continue;
    }
    if (node.ignored !== true) inside.push(node);
    queue.push(...(node.childIds ?? []));
  }
  return { nodes: inside, whole };
}

/**
 * Whether a condition holds on one look. `known(true)` and `known(false)` only on positive evidence: a match is
 * enough to say something is there, but saying it is not there (or that a `gone` condition is met) needs a complete
 * tree with every field readable. Anything else is `unknown`, never false (#3498).
 */
export function evaluateCondition(conditionToCheck: Condition, tree: AxTree): Evidence<boolean> {
  if ("dialog" in conditionToCheck) {
    const open = present(tree.nodes.filter((node) => node.ignored !== true), null, tree.complete);
    if (open.state !== "known") return open;
    return known(conditionToCheck.dialog === "opened" ? open.value : !open.value);
  }
  const target = "text" in conditionToCheck ? { text: conditionToCheck.text }
    : "element" in conditionToCheck ? conditionToCheck.element
    : "text" in conditionToCheck.gone ? { text: conditionToCheck.gone.text } : conditionToCheck.gone.element;
  const scope = region(tree, conditionToCheck.within);
  if ("why" in scope) {
    // A region missing from a complete look does not hold the text. That is not proof that something is gone, and a
    // region that cannot be told apart might hold it.
    return "gone" in conditionToCheck || !scope.none ? unknown(scope.why) : known(false);
  }
  const found = present(scope.nodes, target, scope.whole);
  if (!("gone" in conditionToCheck) || found.state !== "known") return found;
  return known(!found.value);
}

/** Whether a target (or, for `null`, any dialog) is among the nodes. */
function present(nodes: readonly AxNode[], target: { readonly text: string } | ElementTarget | null, whole: boolean): Evidence<boolean> {
  let unreadable = false;
  for (const node of nodes) {
    const hit = target === null ? dialogHit(node) : matches(node, target);
    if (hit === true) return known(true);
    if (hit === "unreadable") unreadable = true;
  }
  if (!whole) return unknown("the look was cut short, so it cannot show that something is not there");
  if (unreadable) return unknown("a field the condition needs could not be read");
  return known(false);
}

function dialogHit(node: AxNode): boolean | "unreadable" {
  const role = field(node.role);
  if (role.state === "unreadable") return "unreadable";
  return role.state === "text" && DIALOG_ROLES.has(role.value.toLowerCase());
}

/**
 * What a wait found. `verified`: false before, true after. `already_true`: true before and after, so the step proved
 * nothing. `failed`: still false when the wait ran out. `unknown`: the baseline or the last read could not be trusted.
 */
export type ExpectOutcome = "verified" | "already_true" | "failed" | "unknown";

/** How the step that carried the expectation is reported. Only `verified` is ever `confirmed`. */
export type StepStatus = "confirmed" | "unverifiable" | "sent_and_failed";

export function judge(before: Evidence<boolean>, after: Evidence<boolean>): ExpectOutcome {
  if (after.state !== "known") return "unknown";
  if (!after.value) return "failed";
  if (before.state !== "known") return "unknown";
  return before.value ? "already_true" : "verified";
}

export function stepStatus(outcome: ExpectOutcome): StepStatus {
  return outcome === "verified" ? "confirmed" : outcome === "failed" ? "sent_and_failed" : "unverifiable";
}

export interface WaitOptions {
  readonly timeoutMs: number;
  readonly intervalMs?: number;
  /** Time left in the session. A wait never runs past it. */
  readonly remainingMs?: number;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface WaitResult {
  /** True only when the last read said the condition holds. A timeout is `met: false`, never an error. */
  readonly met: boolean;
  readonly outcome: ExpectOutcome;
  readonly status: StepStatus;
  readonly baseline: Evidence<boolean>["state"];
  readonly elapsedMs: number;
  readonly polls: number;
}

/**
 * Polls `read` until the condition holds or the wait runs out, then judges the change against `baseline`, which the
 * caller read before it sent anything. It stops at the first read that says the condition holds, retries nothing
 * itself, and lets an error thrown by `read` (a refusal, for example) reach the caller.
 */
export async function waitFor(baseline: Evidence<boolean>, read: () => Promise<Evidence<boolean>>, options: WaitOptions): Promise<WaitResult> {
  if (!Number.isInteger(options.timeoutMs) || options.timeoutMs < 0 || options.timeoutMs > MAX_TIMEOUT_MS) {
    throw new RangeError(`a wait must last from 0 to ${MAX_TIMEOUT_MS} ms`);
  }
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const interval = Math.max(10, options.intervalMs ?? DEFAULT_INTERVAL_MS);
  const budget = Math.max(0, Math.min(options.timeoutMs, options.remainingMs ?? options.timeoutMs));
  const startedAt = now();
  const done = (last: Evidence<boolean>, polls: number): WaitResult => {
    const outcome = polls === 0 ? "unknown" : judge(baseline, last);
    return { met: last.state === "known" && last.value, outcome, status: stepStatus(outcome), baseline: baseline.state, elapsedMs: Math.max(0, now() - startedAt), polls };
  };
  let last: Evidence<boolean> = unknown("not read");
  if (budget === 0) return done(last, 0);
  let polls = 0;
  while (true) {
    last = await read();
    polls += 1;
    if (last.state === "known" && last.value) return done(last, polls);
    const left = startedAt + budget - now();
    if (left <= 0) return done(last, polls);
    await sleep(Math.min(interval, left));
  }
}

/** Reads a condition from fresh accessibility trees, for `waitFor`. Each call is one read. */
export const treeReader = (conditionToCheck: Condition, readTree: () => Promise<AxTree>) =>
  async (): Promise<Evidence<boolean>> => evaluateCondition(conditionToCheck, await readTree());
