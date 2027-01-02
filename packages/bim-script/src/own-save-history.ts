// SPDX-License-Identifier: Apache-2.0
import { missingUndoImportStart, undoneRevisions, type Changeset } from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import type { ScriptUndoHistory } from "./slice";
import { ScriptBuildError, workingSlice } from "./working";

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

/** Read only the undo history declared by this run. */
function undoRead(ctx: ScriptContext, helper: string): Extract<ScriptUndoHistory, { readonly history: unknown }> {
  const slice = workingSlice(ctx, helper);
  if (slice?.reads.undo === undefined) throw new ScriptBuildError(`${helper}: declare reads: { undo: true } so the host reads this branch's recent history.`);
  // An older host reads no history: nothing of yours is in it (an undo step then says so in words).
  const read = slice.undo ?? { actorId: "", history: [] };
  if ("refused" in read) throw new ScriptBuildError(`${helper}: ${read.refused}`);
  return read;
}

/** One actor filter and undo interpretation for both revision and session reads. */
export function ownSaveHistory(ctx: ScriptContext, helper: string) {
  const read = undoRead(ctx, helper);
  const rows = [...read.history].sort((a, b) => a.revision - b.revision);
  const usable = rows.filter(readable);
  const own = usable.filter(cs => read.actorId !== "" && cs.actor.id === read.actorId);
  const unreadable = rows.filter(cs => !readable(cs) && read.actorId !== "" && nestedString(cs, "actor", "id") === read.actorId).length;
  const missing = missingUndoImportStart(usable);
  if (missing !== undefined && !read.cancelledInWindow) {
    throw new ScriptBuildError(helper + ": history is incomplete for an import undo. Read from revision " + missing + ".");
  }
  const undone = missing === undefined ? undoneRevisions(usable) : new Set(read.cancelledInWindow);
  return { rows, own, undone, unreadable };
}
