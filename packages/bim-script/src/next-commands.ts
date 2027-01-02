// SPDX-License-Identifier: Apache-2.0
/**
 * Suggest the next command from earlier command sequences (#5283, slice 2).
 *
 * A back-off Markov ranker: it looks at the last three commands, and when
 * that context was never followed by anything it backs off to the last two,
 * then the last one, then to plain frequency. Each order only fills the
 * places the longer one left, so a suggestion always says which context it
 * matched and how often. Counts never cross a session boundary.
 *
 * Pure and deterministic: no model, no storage, no network. It sees only
 * the sequences it is given, and answers with command types and counts.
 * The idea follows Du et al. (2025), "BIM command recommendation"; nothing
 * of their code is used.
 */
import { ScriptBuildError } from "./working";

/** Longest context the ranker looks at. */
export const NEXT_COMMANDS_MAX_ORDER = 3;
/** Most suggestions one call returns. */
export const NEXT_COMMANDS_MAX_K = 20;
/** Most commands, over all sessions, one call ranks from. */
export const NEXT_COMMANDS_MAX_STEPS = 10_000;
const MAX_SESSIONS = 2_000;
const MAX_COMMAND_LENGTH = 120;

/** Which context gave a suggestion: 3, 2 or 1 commands, or 0 for plain frequency. */
export type NextCommandOrder = 0 | 1 | 2 | 3;

/**
 * What the ranker learns from: sessions oldest first, each a list of command
 * types oldest first (what `history.commandSequence` gives, one list per
 * session). `context` is the recent commands to continue, oldest first;
 * by default the end of the last session.
 */
export interface NextCommandsInput {
  readonly sessions: readonly (readonly string[])[];
  readonly context?: readonly string[];
}

export interface NextCommandsOptions {
  /** How many suggestions, 1 to 20 (default 5). */
  readonly k?: number;
  /** Longest context to match, 1 to 3 (default 3). */
  readonly maxOrder?: number;
}

export interface NextCommandSuggestion {
  /** 1 for the best suggestion. */
  readonly rank: number;
  readonly command: string;
  /** The context length that gave it: 3, 2 or 1, or 0 for plain frequency. */
  readonly order: NextCommandOrder;
  /** The commands it matched, oldest first (empty for order 0). */
  readonly matched: readonly string[];
  /** How often `command` came right after `matched` (order 0: how often it appears). */
  readonly count: number;
  /** How often `matched` was followed by any command (order 0: all commands). */
  readonly of: number;
  /** count / of, to three decimals. */
  readonly share: number;
  /** The same in words. */
  readonly evidence: string;
}

/** One back-off step: the context tried and how many continuations it had. */
export interface NextCommandsOrderTried {
  readonly order: NextCommandOrder;
  readonly matched: readonly string[];
  readonly continuations: number;
  /** How many suggestions this step added. */
  readonly added: number;
}

export interface NextCommandsResult {
  /** True when only the most recent 10,000 inferred commands fit. */
  readonly truncated?: true;
  readonly suggestions: readonly NextCommandSuggestion[];
  /** The context used, oldest first (at most `maxOrder` commands). */
  readonly context: readonly string[];
  /** The orders tried, longest first, ending with frequency. */
  readonly tried: readonly NextCommandsOrderTried[];
  readonly sessions: number;
  readonly commands: number;
  /** Why there are no suggestions, when there are none. */
  readonly reason?: string;
}


function commandList(value: unknown, label: string, helper: string): readonly string[] {
  if (!Array.isArray(value)) throw new ScriptBuildError(`${helper}: ${label} must be a list of command types.`);
  return value.map((command: unknown, i) => {
    if (typeof command !== "string" || !command.trim() || command.length > MAX_COMMAND_LENGTH) {
      throw new ScriptBuildError(`${helper}: ${label}[${i}] must be a command type of 1 to ${MAX_COMMAND_LENGTH} characters.`);
    }
    return command;
  });
}

function wholeIn(value: unknown, fallback: number, min: number, max: number, label: string, helper: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new ScriptBuildError(`${helper}: ${label} must be a whole number from ${min} to ${max}.`);
  }
  return value;
}

/** Most first, then the more frequent command overall, then by name (code units, not locale). */
function byCount(overall: ReadonlyMap<string, number>) {
  return (a: readonly [string, number], b: readonly [string, number]): number =>
    b[1] - a[1] || (overall.get(b[0]) ?? 0) - (overall.get(a[0]) ?? 0) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

function evidenceOf(command: string, order: NextCommandOrder, matched: readonly string[], count: number, of: number): string {
  if (order === 0) return `${command} is ${count} of all ${of} commands (no longer context matched).`;
  return `After ${matched.join(" → ")}, ${command} came next ${count} of ${of} times.`;
}

/**
 * Rank the likely next commands after `context` from earlier sessions.
 * Ties break by overall frequency, then by command name, so the same input
 * always gives the same answer.
 */
export function rankNextCommands(input: NextCommandsInput, options: NextCommandsOptions = {}, helper = "rankNextCommands"): NextCommandsResult {
  if (!input || typeof input !== "object") throw new ScriptBuildError(`${helper}: give { sessions }.`);
  if (!Array.isArray(input.sessions)) throw new ScriptBuildError(`${helper}: sessions must be a list of sessions, each a list of command types.`);
  if (input.sessions.length > MAX_SESSIONS) throw new ScriptBuildError(`${helper}: at most ${MAX_SESSIONS} sessions (got ${input.sessions.length}).`);
  const k = wholeIn(options.k, 5, 1, NEXT_COMMANDS_MAX_K, "k", helper);
  const maxOrder = wholeIn(options.maxOrder, NEXT_COMMANDS_MAX_ORDER, 1, NEXT_COMMANDS_MAX_ORDER, "maxOrder", helper);
  const sessions = input.sessions.map((s, i) => commandList(s, `sessions[${i}]`, helper)).filter((s) => s.length > 0);
  const commands = sessions.reduce((n, s) => n + s.length, 0);
  if (commands > NEXT_COMMANDS_MAX_STEPS) throw new ScriptBuildError(`${helper}: at most ${NEXT_COMMANDS_MAX_STEPS} commands over all sessions (got ${commands}).`);
  const given = input.context === undefined ? (sessions.at(-1) ?? []) : commandList(input.context, "context", helper);
  const context = given.slice(-maxOrder);

  if (commands === 0) {
    return { suggestions: [], context, tried: [], sessions: 0, commands: 0, reason: "No commands to learn from." };
  }

  // Counts: overall frequency, and for each order n the commands that came right after each n-command context.
  const overall = new Map<string, number>();
  // Only suffixes of this request can contribute. Exact comparisons also
  // keep arbitrary command names from colliding at a separator.
  const follows = new Map<number, Map<string, number>>();
  for (const session of sessions) {
    session.forEach((next, i) => {
      overall.set(next, (overall.get(next) ?? 0) + 1);
      for (let n = 1; n <= context.length && n <= i; n++) {
        if (session[i - n] !== context[context.length - n]) break;
        const after = follows.get(n) ?? new Map<string, number>();
        follows.set(n, after);
        after.set(next, (after.get(next) ?? 0) + 1);
      }
    });
  }

  const order = byCount(overall);
  const picked = new Set<string>();
  const suggestions: NextCommandSuggestion[] = [];
  const tried: NextCommandsOrderTried[] = [];
  const take = (entries: readonly (readonly [string, number])[], n: NextCommandOrder, matched: readonly string[], of: number): number => {
    let added = 0;
    for (const [command, count] of [...entries].sort(order)) {
      if (suggestions.length >= k) break;
      if (picked.has(command)) continue;
      picked.add(command);
      added++;
      suggestions.push({
        rank: suggestions.length + 1, command, order: n, matched, count, of,
        share: Math.round((count / of) * 1000) / 1000,
        evidence: evidenceOf(command, n, matched, count, of),
      });
    }
    return added;
  };

  for (let n = context.length; n >= 1; n--) {
    if (suggestions.length >= k) break;
    const matched = context.slice(-n);
    const after = follows.get(n);
    const continuations = after ? [...after.values()].reduce((a, b) => a + b, 0) : 0;
    const added = after ? take([...after.entries()], n as NextCommandOrder, matched, continuations) : 0;
    tried.push({ order: n as NextCommandOrder, matched, continuations, added });
  }
  if (suggestions.length < k) {
    const added = take([...overall.entries()], 0, [], commands);
    tried.push({ order: 0, matched: [], continuations: commands, added });
  }
  return { suggestions, context, tried, sessions: sessions.length, commands };
}
