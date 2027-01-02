// SPDX-License-Identifier: Apache-2.0
import { missingUndoImportStart, undoneRevisions } from "@permitzip/bim-kernel";
import { RECENT_UNDO_CHANGESETS, type ScriptUndoHistory } from "@permitzip/bim-script";
import type { AgentSession } from "@permitzip/bim-sync";

/**
 * `reads.undo` (#1335): this session's branch history from that revision to
 * the head the slice was read at, and the actor the run edits as, or the
 * server's reason in words. The server decides the undo again on apply.
 */
export async function readUndoHistory(session: Pick<AgentSession, "undoHistory" | "actorId">, declared: number | true, head: number, branchBase: number | undefined): Promise<ScriptUndoHistory> {
  if (typeof session.undoHistory !== "function" || typeof session.actorId !== "function") {
    return { refused: "This host can't read the model's history for an undo yet." };
  }
  // `true`: the branch's recent saves, as many as the server keeps (never Main's from before the branch started).
  const recent = declared === true;
  const from = recent ? Math.max(1, head - RECENT_UNDO_CHANGESETS + 1, (branchBase ?? 0) + 1) : declared;
  if (recent && from > head) return { actorId: session.actorId(), history: [] };
  if (from > head) return { refused: `Revision ${from} isn't saved on this model yet (it is at Rev ${head}).` };
  try {
    const read = await session.undoHistory(from, recent ? { recent: true } : {});
    if (!read.ok) return { refused: read.reason };
    const history = read.changesets.filter(cs => cs.revision <= head);
    const start = missingUndoImportStart(history);
    if (start === undefined) return { actorId: session.actorId(), history };
    // Reuse the bounded, permission-checked branch read. No older elements,
    // notes, actor IDs or revisions go into the script's declared window.
    if (start <= (branchBase ?? 0)) return { refused: "The import starts outside this branch's history." };
    const expanded = await session.undoHistory(start);
    if (!expanded.ok) return { refused: expanded.reason };
    const first = history.reduce((min, cs) => Math.min(min, cs.revision), head);
    const full = [...expanded.changesets.filter(cs => cs.revision >= start && cs.revision < first), ...history];
    if (missingUndoImportStart(full) !== undefined || !full.some(cs => cs.revision === start &&
      cs.command.type === "import_elements" && cs.command.startsImport && cs.clientSessionId !== undefined)) {
      return { refused: "The import start needed for this undo is missing from the branch history." };
    }
    const cancelled = undoneRevisions(full);
    return { actorId: session.actorId(), history, cancelledInWindow: history.filter(cs => cancelled.has(cs.revision)).map(cs => cs.revision) };
  } catch (err) {
    return { refused: `The model server didn't answer the history read (${err instanceof Error ? err.message : String(err)}). Try again.` };
  }
}
