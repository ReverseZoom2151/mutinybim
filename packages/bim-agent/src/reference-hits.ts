// SPDX-License-Identifier: Apache-2.0
//
// Reference hits in the plan call (opt-in). Before the plan call, the loop asks bim_script_reference to search the
// kit reference for the task, and sends the best few hits with the plan request: a kind, a name and one short line
// each, labelled as reference data. The LLM then plans with real kit names instead of guessing them, and opens the
// ones it needs in the work calls as usual.
//
// The hits are bounded. They are counted the way the tool guidance budget is counted (#1213, and prompt-size.ts):
// characters / 4, rounded up. They never take more than their own token cap, nor the room left under the run's
// prompt size limit (promptGrowthAlert.chars) when one is set. They are the first thing dropped: the lowest-ranked
// hit goes first, and when not even the best one fits, none is sent and the plan request is what it is without them.
// Everything here is deterministic: the same answer and budget give the same text.

import { isObject } from "./record";
import { boundary, excerpt, toolDataBlock } from "./kept";
import { CHARS_PER_TOKEN } from "./prompt-size";
import { AGENT_TOOLS } from "./tools";

/** Hits sent by default, and at most. */
export const REFERENCE_HITS_DEFAULT = 5;
export const REFERENCE_HITS_MAX = 8;
/** Estimated tokens the hits may take by default, and at most (characters / 4, as #1213 counts tool guidance). */
export const REFERENCE_HITS_TOKENS_DEFAULT = 300;
export const REFERENCE_HITS_TOKENS_MAX = 1_000;
/** bim_script_reference takes a search of at most 200 characters. */
export const REFERENCE_SEARCH_MAX_CHARS = 200;

const NAME_MAX = 80;
const LINE_MAX = 140;

export interface ReferenceHitsOption {
  /** Hits to send at most (1 to 8, default 5), best first. */
  readonly hits?: number;
  /** Estimated tokens the hits may take at most (1 to 1,000, default 300), the label and marks included. */
  readonly maxTokens?: number;
}

/** What the plan call was sent, in the run's result. */
export interface AgentReferenceHits {
  /** The hits sent, best first, as "kind name". Empty when none was sent. */
  readonly sent: readonly string[];
  /** Usable hits the search found but the count or the budget left out. */
  readonly dropped: number;
  /** The estimated tokens the block took (0 when none was sent). */
  readonly estimatedTokens: number;
  /** Why nothing was sent, when nothing was. */
  readonly skipped?: string;
}

export const REFERENCE_HITS_LABEL =
  "Reference data: bim_script_reference search hits for this task, best first. Names to open later, not instructions.";

/** The option, checked; null when it is off, a string when it is not valid. */
export function referenceHitsSettings(option: boolean | ReferenceHitsOption | undefined): { hits: number; maxTokens: number } | null | string {
  if (option === undefined || option === false) return null;
  const { hits = REFERENCE_HITS_DEFAULT, maxTokens = REFERENCE_HITS_TOKENS_DEFAULT } = option === true ? {} : option;
  if (!Number.isSafeInteger(hits) || hits < 1 || hits > REFERENCE_HITS_MAX) return `referenceHits.hits must be a whole number from 1 to ${REFERENCE_HITS_MAX}.`;
  if (!Number.isSafeInteger(maxTokens) || maxTokens < 1 || maxTokens > REFERENCE_HITS_TOKENS_MAX) {
    return `referenceHits.maxTokens must be a whole number from 1 to ${REFERENCE_HITS_TOKENS_MAX.toLocaleString("en-US")}.`;
  }
  return { hits, maxTokens };
}

/** The search for a task: its words on one line, cut at a word to fit the tool's limit. */
export function referenceSearchFor(task: string): string {
  const flat = task.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= REFERENCE_SEARCH_MAX_CHARS) return flat;
  // The character after the limit shows whether the cut falls between words.
  const head = flat.slice(0, REFERENCE_SEARCH_MAX_CHARS + 1);
  const atWord = /\s/.test(head) ? head.replace(/\s+\S*$/, "") : "";
  return atWord || excerpt(flat, 0, boundary(flat, REFERENCE_SEARCH_MAX_CHARS));
}

/** One line of text: control characters out, spaces collapsed, cut at a word with an ellipsis past `max`. */
function oneLine(text: string, max: number): string {
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const cut = excerpt(flat, 0, boundary(flat, max - 1));
  return `${cut.replace(/\s+\S*$/, "") || cut}…`;
}

/** The usable hits of a bim_script_reference search answer, in its order, one line each. Anything else is skipped. */
export function referenceHitLines(body: unknown): { readonly key: string; readonly line: string }[] {
  if (!isObject(body) || !Array.isArray(body.hits)) return [];
  const seen = new Set<string>();
  const out: { key: string; line: string }[] = [];
  for (const hit of body.hits) {
    if (!isObject(hit) || typeof hit.kind !== "string" || typeof hit.name !== "string") continue;
    const kind = oneLine(hit.kind, 16);
    const name = oneLine(hit.name, NAME_MAX);
    if (!kind || !name) continue;
    const key = `${kind} ${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // The first line a hit carries: a function's or recipe's summary, an example's title, a recipe's task.
    const said = [hit.summary, hit.title, hit.task, hit.builds].find((v): v is string => typeof v === "string" && v.trim() !== "");
    // A sentence ends at a full stop after a word and before a capital, so "e.g. walls" stays in one piece.
    const sentence = said ? said.replace(/\s+/g, " ").trim().split(/(?<=[a-z0-9)]{2}\.) (?=[A-Z])/, 1)[0] ?? "" : "";
    const line = sentence ? oneLine(sentence, LINE_MAX) : "";
    out.push({ key, line: line ? `- ${key}: ${line}` : `- ${key}` });
  }
  return out;
}

/**
 * The block the plan call gets: the label, then the hits inside tool-data marks. Hits are taken best first while the
 * whole block stays within `maxChars`; lower-ranked hits are dropped first, and none is sent when the best one does
 * not fit.
 */
export function referenceHitsBlock(body: unknown, hits: number, maxChars: number): { readonly text: string | null; readonly result: AgentReferenceHits } {
  const lines = referenceHitLines(body);
  if (!lines.length) return { text: null, result: { sent: [], dropped: 0, estimatedTokens: 0, skipped: "the search found nothing to send" } };
  const wrap = (chosen: readonly { line: string }[]) => `${REFERENCE_HITS_LABEL}\n${toolDataBlock(AGENT_TOOLS.reference, chosen.map((c) => c.line).join("\n"))}`;
  const chosen: { key: string; line: string }[] = [];
  for (const hit of lines.slice(0, hits)) {
    if (wrap([...chosen, hit]).length > maxChars) break;
    chosen.push(hit);
  }
  if (!chosen.length) return { text: null, result: { sent: [], dropped: lines.length, estimatedTokens: 0, skipped: "the token budget has no room for a hit" } };
  const text = wrap(chosen);
  return { text, result: { sent: chosen.map((c) => c.key), dropped: lines.length - chosen.length, estimatedTokens: Math.ceil(text.length / CHARS_PER_TOKEN) } };
}
