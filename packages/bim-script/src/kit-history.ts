// SPDX-License-Identifier: Apache-2.0
import { undoneRevisions, type Changeset } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import { ScriptBuildError, workingSlice } from "./working";

/**
 * Learn from your own command history (#5283). Reads only the saves the
 * script's `reads: { undo }` already gave it, on this run, and only the
 * caller's own: nothing is stored or sent, and no one else's id, name or
 * session comes out.
 */

/** `history.commandSequence` options. */
export interface CommandSequenceSpec {
  /** Start a new session when your next save comes more than this many minutes after the last (default 30, at most 10080). */
  readonly gapMinutes?: number;
}

/** One step of a session: a command, with the saves that repeated it back to back folded into `count`. */
export interface CommandSequenceStep {
  /** The command the save made (`batch_edits` for a script result). */
  readonly command: string;
  /** The script result's label when it had one. Repeats fold only when the label matches too. */
  readonly label?: string;
  /** How many saves in a row made it. */
  readonly count: number;
  /** The revisions folded into this step, oldest first. */
  readonly revisions: readonly number[];
  /** When the first and last of them were saved. */
  readonly at: string;
  readonly lastAt: string;
  /** Seconds since the previous step of the session ended; null for a session's first step or an unreadable time. */
  readonly gapSeconds: number | null;
}

/** A run of your saves with no session change and no gap longer than `gapMinutes`. */
export interface CommandSequenceSession {
  /** Why the session starts here: the first save read, a different editor or agent session, or a long gap. */
  readonly startedBy: "first" | "session" | "gap";
  readonly startedAt: string;
  readonly endedAt: string;
  /** Saves in the session (the sum of the steps' counts). */
  readonly saves: number;
  readonly steps: readonly CommandSequenceStep[];
}

/** `history.commandSequence` result: your own saves as sessions, oldest first. */
export interface CommandSequence {
  readonly sessions: readonly CommandSequenceSession[];
  /** Your saves kept in the sessions. */
  readonly saves: number;
  /** Your saves left out: undo steps, saves a standing undo took back, and rows the host sent without a readable command. */
  readonly leftOut: { readonly undo: number; readonly undone: number; readonly unreadable: number };
  readonly gapMinutes: number;
  /** The oldest revision the host read (yours or not), or null when it read none: older saves are not in the answer. */
  readonly fromRevision: number | null;
}

const COMMAND_SEQUENCE_OPTIONS = knownOptionKeys<CommandSequenceSpec>({ gapMinutes: true });
const ONLY_YOURS = "commandSequence reads only your own saves; another person's or agent's patterns are not read";
const DEFAULT_GAP_MINUTES = 30;
const MAX_GAP_MINUTES = 7 * 24 * 60;

interface OwnSave {
  readonly revision: number;
  readonly command: string;
  readonly label?: string;
  readonly at: string;
  readonly time: number | null;
  readonly session: string | undefined;
}

/** A string field of an object field of a row the host sent (the slice checks only each row's revision). */
function nestedString(row: object, outer: "actor" | "command", inner: "id" | "type"): string | undefined {
  if (!(outer in row)) return undefined;
  const value: unknown = Reflect.get(row, outer);
  if (typeof value !== "object" || value === null || !(inner in value)) return undefined;
  const field: unknown = Reflect.get(value, inner);
  return typeof field === "string" ? field : undefined;
}

/** A row with what the sequence reads: an actor id and a command type. */
function readable(cs: Changeset): boolean {
  return nestedString(cs, "actor", "id") !== undefined && nestedString(cs, "command", "type") !== undefined;
}

function labelOf(cs: Changeset): string | undefined {
  const label = "label" in cs.command && typeof cs.command.label === "string" ? cs.command.label.trim() : "";
  return label || undefined;
}

function timeOf(committedAt: unknown): number | null {
  if (typeof committedAt !== "string") return null;
  const t = Date.parse(committedAt);
  return Number.isFinite(t) ? t : null;
}

export const history = {
  /**
   * Your own saves on this branch as sessions of commands, oldest first, from
   * the history the script declared with `reads: { undo: true }` (or
   * `{ undo: <revision> }`). Undo steps and the saves they took back are left
   * out (undoing an undo brings the save back), repeats in a row fold into one
   * step with a count, and each step carries the time since the one before.
   * A new session starts when the editor or agent session changes or after a
   * gap longer than `gapMinutes`.
   */
  commandSequence(ctx: ScriptContext, spec: CommandSequenceSpec = {}): CommandSequence {
    const helper = "history.commandSequence";
    if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw new ScriptBuildError(`${helper} takes an optional { gapMinutes?: number } object.`);
    assertKnownOptions(spec, COMMAND_SEQUENCE_OPTIONS, helper, { actor: ONLY_YOURS, actors: ONLY_YOURS, actorId: ONLY_YOURS, who: ONLY_YOURS });
    const gapMinutes = spec.gapMinutes ?? DEFAULT_GAP_MINUTES;
    if (typeof gapMinutes !== "number" || !Number.isFinite(gapMinutes) || gapMinutes <= 0 || gapMinutes > MAX_GAP_MINUTES) {
      throw new ScriptBuildError(`${helper}: gapMinutes must be a number of minutes above 0 and at most ${MAX_GAP_MINUTES} (a week).`);
    }
    const slice = workingSlice(ctx, helper);
    if (slice?.reads.undo === undefined) throw new ScriptBuildError(`${helper}: declare reads: { undo: true } so the host reads this branch's recent history.`);
    // An older host reads no history: nothing of yours is in it.
    const read = slice.undo ?? { actorId: "", history: [] };
    if ("refused" in read) throw new ScriptBuildError(`${helper}: ${read.refused}`);

    const rows = [...read.history].sort((a, b) => a.revision - b.revision);
    const usable = rows.filter(readable);
    const undone = undoneRevisions(usable);
    const mine = (cs: Changeset) => read.actorId !== "" && cs.actor.id === read.actorId;
    const leftOut = {
      undo: usable.filter((cs) => mine(cs) && cs.command.type === "undo").length,
      undone: usable.filter((cs) => mine(cs) && cs.command.type !== "undo" && undone.has(cs.revision)).length,
      unreadable: rows.filter((cs) => !readable(cs) && read.actorId !== "" && nestedString(cs, "actor", "id") === read.actorId).length,
    };
    const saves: OwnSave[] = usable
      .filter((cs) => mine(cs) && cs.command.type !== "undo" && !undone.has(cs.revision))
      .map((cs) => {
        const label = labelOf(cs);
        return {
          revision: cs.revision,
          command: cs.command.type,
          ...(label ? { label } : {}),
          at: typeof cs.committedAt === "string" ? cs.committedAt : "",
          time: timeOf(cs.committedAt),
          session: typeof cs.clientSessionId === "string" ? cs.clientSessionId : undefined,
        };
      });

    const gapMs = gapMinutes * 60_000;
    const sessions: CommandSequenceSession[] = [];
    let steps: CommandSequenceStep[] = [];
    let startedBy: CommandSequenceSession["startedBy"] = "first";
    let prev: OwnSave | undefined;
    const close = () => {
      const first = steps[0];
      const last = steps.at(-1);
      if (!first || !last) return;
      sessions.push({ startedBy, startedAt: first.at, endedAt: last.lastAt, saves: steps.reduce((n, s) => n + s.count, 0), steps });
      steps = [];
    };
    for (const save of saves) {
      const gap = prev && prev.time !== null && save.time !== null ? save.time - prev.time : null;
      if (prev) {
        const reason = save.session !== prev.session ? "session" : gap !== null && gap > gapMs ? "gap" : null;
        if (reason) {
          close();
          startedBy = reason;
        }
      }
      const last = steps.at(-1);
      if (last && last.command === save.command && last.label === save.label) {
        steps[steps.length - 1] = { ...last, count: last.count + 1, revisions: [...last.revisions, save.revision], lastAt: save.at };
      } else {
        steps.push({
          command: save.command,
          ...(save.label ? { label: save.label } : {}),
          count: 1,
          revisions: [save.revision],
          at: save.at,
          lastAt: save.at,
          gapSeconds: last && gap !== null ? Math.round(gap / 1000) : null,
        });
      }
      prev = save;
    }
    close();
    return { sessions, saves: saves.length, leftOut, gapMinutes, fromRevision: rows[0]?.revision ?? null };
  },
};
