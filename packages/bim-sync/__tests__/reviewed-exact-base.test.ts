/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, type Actor, type ModelState } from "@permitzip/bim-kernel";
import { DurableLog, GroupCommitMemoryStore, InMemoryCommitStore, Sequencer } from "../src";

describe.each([false, true])("reviewed exact base (grouped: %p)", (grouped) => {
  it("saves at the reviewed revision, refuses any newer head, and leaves ordinary rebase behavior unchanged", async () => {
    const actor: Actor = { id: "fixture-person", name: "Fixture reviewer", kind: "human" };
    const initial: ModelState = { modelId: "fixture", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const store = grouped ? new GroupCommitMemoryStore(new DurableLog(initial, 0)) : new InMemoryCommitStore(initial);
    const seq = await Sequencer.start(store);
    const send = (id: string, revision: number, elevationMm: number, exact = false) => seq.submit({
      idempotencyKey: "create-" + id, clientSessionId: id, actor, baseRevision: revision,
      command: { type: "create_level", levelId: id, name: "Fixture level " + id, elevationMm },
    }, exact ? { requireExactBase: true } : {});
    expect(seq.groupCommit()).toBe(grouped);
    expect(await send("reviewed", 0, 0, true)).toMatchObject({ status: "committed", revision: 1 });
    expect(await send("refused", 0, 3000, true)).toMatchObject({ status: "rejected", error: { code: "stale_base" } });
    expect(await send("separate", 0, 4000)).toMatchObject({ status: "committed", revision: 2 });
    expect((await seq.head()).elements).not.toHaveProperty("refused");
  });
});
