// SPDX-License-Identifier: Apache-2.0
/**
 * Learn from the command history (#5283). Read-only and local: it analyses
 * only history the script already read (`reads: { undo: true }`), only the
 * caller's own saves by default, and returns command types and counts,
 * never anyone's id or name. Nothing is stored or sent.
 */
import { undoneRevisions, type Changeset } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { rankNextCommands, type NextCommandsResult } from "./next-commands";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, workingSlice } from "./working";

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
  return command.commands.map((step) => step.type).filter((type) => type !== "record_determination");
}

/**
 * Your own saved commands on this branch as sessions, oldest first: undo
 * steps and the revisions a standing undo took back are left out, a script's
 * save counts as the steps it sent, a change of client session starts a new
 * session, and a command repeated back to back counts once.
 */
function ownSessions(ctx: ScriptContext, helper: string): (readonly string[])[] {
  const slice = workingSlice(ctx, helper);
  if (slice?.reads.undo === undefined) {
    throw new ScriptBuildError(`${helper}: declare reads: { undo: true } so the host reads this branch's recent history, or pass sessions.`);
  }
  const read = slice.undo ?? { actorId: "", history: [] };
  if ("refused" in read) throw new ScriptBuildError(`${helper}: ${read.refused}`);
  const undone = undoneRevisions(read.history);
  const own = read.history
    .filter((cs) => cs.actor.id === read.actorId && cs.command.type !== "undo" && !undone.has(cs.revision))
    .sort((a, b) => a.revision - b.revision);
  const sessions: string[][] = [];
  let session: string | undefined;
  let current: string[] | undefined;
  for (const cs of own) {
    if (!current || cs.clientSessionId !== session) {
      current = [];
      sessions.push(current);
      session = cs.clientSessionId;
    }
    for (const type of commandTypesOf(cs.command)) if (current.at(-1) !== type) current.push(type);
  }
  return sessions;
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
    if (!spec || typeof spec !== "object") throw new ScriptBuildError(`${helper}: give an options object or nothing.`);
    assertKnownOptions(spec, NEXT_OPTIONS, helper);
    const options = { k: spec.k, maxOrder: spec.maxOrder };
    const context = spec.context !== undefined ? { context: spec.context } : {};
    if (spec.sessions !== undefined) return rankNextCommands({ sessions: spec.sessions, ...context }, options, helper);
    const result = rankNextCommands({ sessions: ownSessions(ctx, helper), ...context }, options, helper);
    return result.commands > 0 ? result : { ...result, reason: "None of your own saved commands are in the history this run read." };
  },
};
