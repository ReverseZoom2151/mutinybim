/** @jest-environment node */
import type { Changeset } from "@permitzip/bim-kernel";
import { readUndoHistory } from "../src/scripts/read-undo-history";

const saves = Array.from({ length: 102 }, (_, i) => ({
  revision: i + 1, actor: { id: "me" }, clientSessionId: i < 3 ? "import" : "other",
  command: i === 0 ? { type: "import_elements", startsImport: true }
    : i === 1 ? { type: "import_elements" } : i === 2 || i === 3 ? { type: "batch_documents" }
    : i === 101 ? { type: "undo", revision: 1, wholeImport: true } : { type: "move_elements" },
})) as unknown as Changeset[];

it("recovers just the cancellation status for the import's trailing revision", async () => {
  const undoHistory = jest.fn(async (from: number) => ({ ok: true as const, changesets: saves.slice(from - 1) }));
  const result = await readUndoHistory({ undoHistory, actorId: () => "me" }, true, 102, 0);
  expect(undoHistory.mock.calls.map(args => args[0])).toEqual([3, 1]);
  expect(result).toEqual({ actorId: "me", history: saves.slice(2), cancelledInWindow: [3] });
});

it("never reaches into a parent branch or substitutes a denied read", async () => {
  const undoHistory = jest.fn(async (from: number) => from === 1
    ? { ok: false as const, reason: "not available" }
    : { ok: true as const, changesets: saves.slice(from - 1) });
  const session = { undoHistory, actorId: () => "me" };
  expect(await readUndoHistory(session, true, 102, 1)).toEqual({ refused: expect.stringMatching(/branch/) });
  expect(undoHistory).toHaveBeenCalledTimes(1);
  expect(await readUndoHistory(session, true, 102, 0)).toEqual({ refused: "not available" });
});
