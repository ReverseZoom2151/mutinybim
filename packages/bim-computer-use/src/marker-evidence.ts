// SPDX-License-Identifier: Apache-2.0
//
// Is a target inside an approval control? Answered on three states, never two (#3498). The approval marker is one
// fixed data attribute on the element that holds an approval decision (#3449, slice 2). A reader walks from the
// target up to the document root, crossing open shadow roots to their host, and reports one read per step.
//
// Only positive evidence passes: the target is outside every approval control only when every step was read, none
// carries the marker, and the walk reached the root. A step that could not be read, a target that has gone, or a walk
// cut short above the target is `unknown`, and the check refuses with `evidence_unknown`. A marker seen anywhere on
// the walk is enough to refuse, even when the walk was cut further up. Pure and read-only: it sends nothing.

import { type Completeness, type Evidence } from "./evidence";
import { refuse, type Refusal } from "./refusal";

/**
 * One walk from a target to the document root. `chain[0]` is the target itself, then its parent, and so on. Each step
 * is the marker attribute as read: `known` (the step carries the marker, with whatever value it holds), `absent` (read,
 * and the step has no marker) or `unknown` (the read failed or cannot be trusted).
 */
export interface AncestryRead extends Completeness {
  readonly chain: readonly Evidence<string>[];
}

/** Where the target is. `depth` is the step that carries the marker (0 is the target) or the number of steps read. */
export type MarkerPlace = { readonly where: "inside"; readonly depth: number } | { readonly where: "outside"; readonly depth: number };

/**
 * Reads a walk into a place. The answer is `known` only on positive evidence. It is never `absent`: "no approval
 * control here" is a claim of absence, and it needs a complete walk.
 */
export function approvalMarkerPlace(read: Evidence<AncestryRead>): Evidence<MarkerPlace> {
  if (read.state === "unknown") return { state: "unknown", reason: `the target's ancestry could not be read (${read.reason})` };
  if (read.state === "absent") return { state: "unknown", reason: "the target is no longer on the page" };
  const { chain, complete, stopReason } = read.value;
  const marked = chain.findIndex((step) => step.state === "known");
  if (marked >= 0) return { state: "known", value: { where: "inside", depth: marked } };
  if (chain.length === 0) return { state: "unknown", reason: "the walk read no step, not even the target" };
  const unread = chain.findIndex((step) => step.state !== "absent");
  if (unread >= 0) return { state: "unknown", reason: `step ${unread} of the walk could not be read` };
  if (!complete || stopReason !== "complete") {
    return { state: "unknown", reason: `the walk stopped after ${chain.length} step(s) (${complete ? "complete flag disagrees with " : ""}${stopReason}) before the document root` };
  }
  return { state: "known", value: { where: "outside", depth: chain.length } };
}

/**
 * The policy rule: an action on a target is allowed only when the target is known to be outside every approval
 * control. Inside refuses with `approval_control`; anything not known refuses with `evidence_unknown`. Nothing is sent
 * in either case. The detail is our own words: the marker's value comes from the page and is never repeated.
 */
export function checkOutsideApprovalControl(place: Evidence<MarkerPlace>): { readonly ok: true } | Refusal {
  if (place.state === "unknown") return refuse("evidence_unknown", place.reason);
  if (place.state === "absent") return refuse("evidence_unknown", "the target's place could not be shown");
  if (place.value.where === "inside") {
    return refuse("approval_control", place.value.depth === 0 ? "the target carries the approval marker" : `the target is inside an approval control (${place.value.depth} step(s) up)`);
  }
  if (place.value.where === "outside") return { ok: true };
  return refuse("evidence_unknown", "the target's place is not one the policy knows");
}
