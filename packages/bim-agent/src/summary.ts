// SPDX-License-Identifier: Apache-2.0

import { DECLINED, EXPORTS_ASK, NOBODY_TO_ASK, NO_VERIFICATION, UNKNOWN_SCRIPT } from "./approval";
import type { AgentApply } from "./loop";

// Only fixed protocol values may enter a correction request as trusted text.
// A transport failure or an unknown status cannot prove the server did nothing.
const NOT_SAVED = new Set(["not_approved", "stale_preview", "refused", "conflict", "invalid", "blocked"]);

export function uncertainApply(apply: AgentApply): boolean {
  return !apply.landed && !NOT_SAVED.has(apply.status);
}

function revisionOf(apply: AgentApply): number[] {
  const n = apply.revision;
  return apply.landed && n !== null && Number.isSafeInteger(n) && n >= 0 ? [n] : [];
}

/** What the apply records say was saved, in one line a person reads. */
export function savedOutcome(applies: readonly AgentApply[]): string {
  if (!applies.length) return "Recorded outcome: no apply was made, so nothing was saved.";
  const landed = applies.filter((a) => a.landed);
  const uncertain = applies.some(uncertainApply);
  if (!landed.length && !uncertain) return `Recorded outcome: nothing was saved (${applies.map((a) => a.status).join(", ")}).`;
  const revisions = landed.flatMap(revisionOf).map((n) => `Rev ${n}`);
  const summary = `${landed.length} of ${applies.length} ${applies.length === 1 ? "apply" : "applies"} ${uncertain ? "confirmed " : ""}saved${revisions.length ? ` (${revisions.join(", ")})` : ""}.`;
  return `Recorded outcome: ${summary}${uncertain ? " Some results are unconfirmed. Check the model before retrying." : ""}`;
}

/** Give the person a useful next step, without echoing arbitrary tool output as instructions. */
export function fallbackSummary(applies: readonly AgentApply[]): string {
  const facts = savedOutcome(applies);
  const last = applies.at(-1);
  if (last?.status === "stale_preview") return `${facts} Preview the current model again before applying.`;
  if (last?.status !== "not_approved") return facts;
  const reason = [DECLINED, EXPORTS_ASK, NOBODY_TO_ASK, NO_VERIFICATION, UNKNOWN_SCRIPT].find((message) => message === last.message);
  return `${facts} ${reason ?? "Check the approval decision before retrying."}`;
}

const SAVE_CLAIM = /\b(?:saved|applied|landed|committed|added|created|placed|moved|deleted|removed|renamed|updated|changed)\b/gi;
const DENIAL = /\b(?:not|never|no|nothing|none|nobody|without|unable|cannot|failed)\b|n['\u2019]t\b/i;
const REVISION = /\brev(?:ision)?\.?\s*#?\s*(\d+)\b/gi;

/** A conservative check for common English save claims, independent of the actual approval gate. */
export function overstatesSaves(summary: string, applies: readonly AgentApply[]): boolean {
  const revisions = new Set(applies.flatMap(revisionOf));
  const anyLanded = applies.some((a) => a.landed);
  for (const clause of summary.split(/[!?;,\n]|\.(?=\s|$)(?<!\brev\.)|\b(?:but|however|yet|although)\b/i)) {
    for (const m of clause.matchAll(REVISION)) {
      if (!revisions.has(Number(m[1])) && !DENIAL.test(clause.slice(0, m.index))) return true;
    }
    if (anyLanded) continue;
    let start = 0;
    for (const claim of clause.matchAll(SAVE_CLAIM)) {
      const prefix = clause.slice(start, claim.index);
      start = claim.index + claim[0].length;
      if (!DENIAL.test(prefix) && !/^\s+(?:nothing|no\b)/i.test(clause.slice(start))) return true;
    }
  }
  return false;
}
