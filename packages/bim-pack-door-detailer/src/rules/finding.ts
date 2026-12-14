/**
 * What the two model rules (egress_model and fire_reentry) share: which rule owns a broken property, and the one
 * message shape both print. Each rule reports only the properties it owns, so one door can carry both findings when
 * its wiring breaks free egress and fire re-entry at once. Design intent only, never an approval.
 */
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { MAX_MESSAGE, doorName, quoted, type Door } from "bim-pack-openings";
import type { ModelVerdict } from "../check-door";
import type { State, Violation } from "../explore";
import type { OpeningId } from "../ids";
import { meaningOf, stepWords } from "../words";

/** STA-1's re-entry properties: door_detailer.fire_reentry's claim. Every other broken property is egress_model's. */
export const FIRE_REENTRY_PROPERTIES: readonly string[] = ["FireReentry", "PowerLossReentry"];

export const isFireReentry = (v: Violation<State>): boolean => FIRE_REENTRY_PROPERTIES.includes(v.property);

export const at = (ctx: RuleContext, el: Door) => ({ level: ctx.levelNameOf(el), x_ft: el.position.x / 304.8, y_ft: el.position.y / 304.8, z_ft: 0 });

/**
 * "in its starting state" or "in 2 steps: outside plate, controller releases strike". The same step repeated is written
 * once with its count ("0.5 s passes 30 times"), so a trace that waits out a long timer still fits the message cap with
 * every step and the set id after it. The step count stays the full number of steps.
 */
export function formatSteps(actions: readonly string[], opening: OpeningId): string {
  if (actions.length === 0) return "in its starting state";
  const runs: string[] = [];
  for (let i = 0; i < actions.length; ) {
    let j = i + 1;
    while (j < actions.length && actions[j] === actions[i]) j++;
    const words = stepWords(actions[i]!, opening);
    runs.push(j - i === 1 ? words : words + " " + (j - i) + " times");
    i = j;
  }
  return "in " + actions.length + (actions.length === 1 ? " step: " : " steps: ") + runs.join(", ");
}

export function whereText(v: Violation<State>, opening: OpeningId = "STR-1"): string {
  return formatSteps(v.trace.slice(1).map((s) => s.action ?? ""), opening);
}

/** The finding's message for a rule's share of the verdict, or null when that share is empty. */
export function modelMessage(ctx: RuleContext, door: Door, setId: string, verdict: ModelVerdict, own: readonly Violation<State>[]): string | null {
  const [first, ...rest] = own;
  if (!first) return null;
  const more = rest.length > 0 ? ` (+${rest.length} more)` : "";
  const head = doorName(ctx, door) + ": " + verdict.opening + " model fails " + first.property;
  const meaning = " (" + meaningOf(verdict.opening, first.property) + ")";
  const trace = " " + whereText(first, verdict.opening);
  const tail = "; set " + quoted(setId, 24) + more + ".";
  // Give up the gloss before the witness. The read retains the full set id and
  // all steps even for non-repeating traces that exceed the lint limit.
  const full = head + meaning + trace + tail;
  if (full.length <= MAX_MESSAGE) return full;
  return quoted(head + trace, MAX_MESSAGE - tail.length) + tail;
}

/**
 * The finding's subject: the set, the opening model and the broken properties this rule owns, sorted. It is part of
 * the finding id, so accepting one failure never covers a different one on the same door: rewiring that breaks
 * another property reopens the finding.
 */
export function modelSubject(setId: string, verdict: ModelVerdict, own: readonly Violation<State>[]): string {
  const properties = [...new Set(own.map((v) => v.property))].sort();
  return `${setId}/${verdict.opening}:${properties.join(",")}`;
}
