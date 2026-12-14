// SPDX-License-Identifier: Apache-2.0
import type { ScriptContext } from "./context";
import { onWorkingWithout } from "./working";

/**
 * `checks.whichChanged`: which group of elements changed a result. The
 * result is worked out on the script's model as it is, then once more with
 * each group taken out (in memory: nothing is saved), and every group whose
 * removal changes the answer is named. With `before` (the answer from an
 * earlier snapshot), the groups whose removal brings that answer back are
 * named as well: the elements added since that changed it. A tread grid
 * that went dark after 28 mechanical parts were added reads as "mechanical".
 */
export interface WhichChangedSpec<T> {
  /** Named groups of element ids to take out, one group at a time (at most 20 groups of 500 ids). */
  readonly groups: Readonly<Record<string, readonly string[]>>;
  /** Works the result out with kit reads on the ctx it is given; it may not edit or report. */
  readonly result: (ctx: ScriptContext) => T;
  /** The result from an earlier snapshot, when the question is which group made it change. */
  readonly before?: T;
  /** Numbers within this of each other count as equal (default 1e-9). */
  readonly tolerance?: number;
}

export interface WhichChangedGroup<T> {
  readonly group: string;
  readonly ids: readonly string[];
  /** False when the kernel refused to take the group out; `why` says why and `value` is absent (not assessed). */
  readonly removed: boolean;
  readonly why?: string;
  /** The result without this group. */
  readonly value?: T;
  /** Taking the group out changes the result. Null when it couldn't be taken out. */
  readonly changes: boolean | null;
  /** Taking the group out gives `before` again. Null without `before`, or when it couldn't be taken out. */
  readonly restores: boolean | null;
}

export interface WhichChangedReport<T> {
  /** The result on the model as it is. */
  readonly now: T;
  readonly groups: readonly WhichChangedGroup<T>[];
  /** Groups whose removal changes the result. */
  readonly changedBy: readonly string[];
  /** Groups whose removal gives `before` again (empty without `before`). */
  readonly restoredBy: readonly string[];
  /** Groups the kernel wouldn't take out: their effect is not assessed. */
  readonly notAssessed: readonly string[];
  readonly summary: string;
}

const MAX_GROUPS = 20;
const MAX_IDS = 500;

function refuse(message: string): never {
  throw new Error(`checks.whichChanged: ${message}`);
}

/** Plain-data equality, numbers within `tol`. */
export function sameResult(a: unknown, b: unknown, tol: number): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b || Math.abs(a - b) <= tol;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return Object.is(a, b);
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => sameResult(x, bb[i], tol));
  }
  const ka = Object.keys(a).sort();
  const kb = Object.keys(b).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && sameResult((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], tol));
}

export function whichChanged<T>(ctx: ScriptContext, spec: WhichChangedSpec<T>): WhichChangedReport<T> {
  if (!spec || typeof spec.result !== "function") refuse("give result: (ctx) => the value to compare.");
  const entries = Object.entries(spec.groups ?? {});
  if (entries.length === 0) refuse("name at least one group of element ids to take out.");
  if (entries.length > MAX_GROUPS) refuse(`at most ${MAX_GROUPS} groups a call (got ${entries.length}).`);
  const tol = spec.tolerance ?? 1e-9;
  if (!Number.isFinite(tol) || tol < 0) refuse("tolerance must be a finite number of zero or more.");
  const hasBefore = spec.before !== undefined;
  for (const [group, ids] of entries) {
    if (!Array.isArray(ids) || ids.length === 0) refuse(`group ${group} has no element ids.`);
    if (ids.length > MAX_IDS) refuse(`group ${group} has ${ids.length} ids; at most ${MAX_IDS}.`);
    const missing = ids.filter((id) => typeof id !== "string" || ctx.model.find(id) === undefined);
    if (missing.length > 0) refuse(`group ${group} names ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` and ${missing.length - 3} more` : ""}, not in the script's model. Read them (reads.kinds or reads.all) or drop them.`);
  }
  const read = () => {
    const value = spec.result(ctx);
    if (value && typeof value === "object" && "then" in value && typeof value.then === "function") {
      refuse("result must return its value synchronously.");
    }
    return value;
  };
  const baseline = onWorkingWithout(ctx, "checks.whichChanged", [], "the current model", read);
  if (!baseline.removed) refuse(baseline.why);
  const now = baseline.value;
  const groups: WhichChangedGroup<T>[] = entries.map(([group, ids]) => {
    const out = onWorkingWithout(ctx, "checks.whichChanged", ids, `the model without group ${group}`, read);
    if (!out.removed) return { group, ids, removed: false, why: out.why, changes: null, restores: null };
    return {
      group, ids, removed: true, value: out.value,
      changes: !sameResult(out.value, now, tol),
      restores: hasBefore ? sameResult(out.value, spec.before, tol) : null,
    };
  });
  const changedBy = groups.filter((g) => g.changes === true).map((g) => g.group);
  const restoredBy = groups.filter((g) => g.restores === true).map((g) => g.group);
  const notAssessed = groups.filter((g) => !g.removed).map((g) => g.group);
  const list = (xs: readonly string[]) => xs.join(", ");
  const summary = [
    hasBefore
      ? sameResult(now, spec.before, tol)
        ? "The result is the same as before."
        : restoredBy.length > 0
          ? `Taking out ${list(restoredBy)} gives the earlier result back.`
          : "No single group gives the earlier result back."
      : null,
    changedBy.length > 0
      ? `Taking out ${list(changedBy)} changes the result.`
      : groups.some((g) => g.removed) ? "No group that could be taken out changes the result." : null,
    notAssessed.length > 0 ? `Not assessed (couldn't be taken out): ${list(notAssessed)}.` : null,
  ].filter(Boolean).join(" ");
  return { now, groups, changedBy, restoredBy, notAssessed, summary };
}
