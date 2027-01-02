// SPDX-License-Identifier: Apache-2.0
/**
 * Learn from the command history (#5283). Read-only and local: it analyses
 * only history the script already read (`reads: { undo: true }`), only the
 * caller's own saves by default, and returns command types and counts,
 * never anyone's id or name. Nothing is stored or sent.
 */
import { STORYBOOK_CHANGE_NOTE_KEY, type Changeset } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { NEXT_COMMANDS_MAX_STEPS, rankNextCommands, type NextCommandsResult } from "./next-commands";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ownSaveHistory } from "./own-save-history";
import { ScriptBuildError } from "./working";

export interface HistoryNextCommandsSpec {
  /** How many suggestions, 1 to 20 (default 5). */
  readonly k?: number;
  /** Longest context to match, 1 to 3 (default 3). */
  readonly maxOrder?: number;
  /**
   * Rank these sessions (each a list of command types, oldest first) instead
   * of reading your history, for example the sessions `history.commandSequence`
   * gives. Needs no reads.
   */
  readonly sessions?: readonly (readonly string[])[];
  /** The recent commands to continue, oldest first. Default: the end of the last session. */
  readonly context?: readonly string[];
}

const NEXT_OPTIONS = knownOptionKeys<HistoryNextCommandsSpec>({ k: true, maxOrder: true, sessions: true, context: true });

/**
 * The command types one save stands for. A script's save is one `batch_edits`
 * of the steps it sent: those steps count, in order, without the change note
 * (`record_determination`) the host adds for the script's notes.
 */
function commandTypesOf(command: Changeset["command"]): readonly string[] {
  if (command.type !== "batch_edits") return [command.type];
  return command.commands.filter(step => step.type !== "record_determination" || step.key !== STORYBOOK_CHANGE_NOTE_KEY).map(step => step.type);
}

/**
 * Your own saved commands on this branch as sessions, oldest first: undo
 * steps and the revisions a standing undo took back are left out, a script's
 * save counts as the steps it sent, a change of client session starts a new
 * session, and a command repeated back to back counts once.
 */
function ownSessions(ctx: ScriptContext, helper: string) {
  const { own, undone } = ownSaveHistory(ctx, helper);
  // Walk backwards so even a history filled with large batches stays bounded.
  const sessions: string[][] = [];
  let session: string | undefined;
  let current: string[] | undefined;
  let remaining = NEXT_COMMANDS_MAX_STEPS;
  for (const cs of own.reverse()) {
    if (cs.command.type === "undo" || undone.has(cs.revision)) continue;
    if (!current || cs.clientSessionId !== session) {
      current = [];
      sessions.push(current);
      session = cs.clientSessionId;
    }
    const types = commandTypesOf(cs.command);
    for (let i = types.length - 1; i >= 0; i--) {
      const type = types[i];
      if (type === undefined || current.at(-1) === type) continue;
      if (!remaining) return { sessions: sessions.reverse().map(list => list.reverse()), truncated: true };
      current.push(type);
      remaining--;
    }
  }
  return { sessions: sessions.reverse().map(list => list.reverse()), truncated: false };
}

export const history = {
  /**
   * Suggest your likely next commands from your own recent saves (#5283): a
   * back-off Markov ranker that matches your last three commands, then two,
   * then one, then plain frequency. Each suggestion gives the context it
   * matched, the counts and the order used. Ties break by overall frequency,
   * then by name. Reads `reads: { undo: true }` (the branch's last 100 saves)
   * unless you pass `sessions`.
   */
  nextCommands(ctx: ScriptContext, spec: HistoryNextCommandsSpec = {}): NextCommandsResult {
    const helper = "history.nextCommands";
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError(`${helper}: give an options object or nothing.`);
    assertKnownOptions(spec, NEXT_OPTIONS, helper);
    const options = { k: spec.k, maxOrder: spec.maxOrder };
    const context = spec.context !== undefined ? { context: spec.context } : {};
    if (spec.sessions !== undefined) return rankNextCommands({ sessions: spec.sessions, ...context }, options, helper);
    const { sessions, truncated } = ownSessions(ctx, helper);
    const result = rankNextCommands({ sessions, ...context }, options, helper);
    if (truncated) return { ...result, truncated: true };
    return result.commands > 0 ? result : { ...result, reason: "None of your own saved commands are in the history this run read." };
  },
};
