/**
 * @jest-environment node
 *
 * #5283 slice 2: `history.nextCommands`, a back-off Markov ranker over
 * command types. Fixed sequences give exact rankings; each order only fills
 * what a longer one left; ties break by overall frequency, then name; an
 * empty history answers with a reason; each suggestion carries its evidence.
 * Only the caller's own saves are read, and nobody's id comes back.
 */
import { DEFAULT_SETTINGS, commandSchema, planCommit, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, history, rankNextCommands, runScript, sliceModel, type NextCommandsResult, type ScriptUndoHistory } from "../src/index";

const commands = (r: NextCommandsResult) => r.suggestions.map((s) => [s.command, s.order]);

describe("rankNextCommands (#5283)", () => {
  it("uses the longest context that was seen, then backs off to fill", () => {
    const r = rankNextCommands({
      sessions: [
        ["a", "b", "c", "d"],
        ["x", "b", "c", "e"],
        ["x", "b", "c", "e"],
        ["c", "f"],
        ["g", "g", "g"],
      ],
      context: ["a", "b", "c"],
    }, { k: 5 });
    // a b c → d once (order 3); b c → e twice (order 2); c → f (order 1); then frequency: c 4, then b and g tie at 3 and go by name.
    expect(commands(r)).toEqual([["d", 3], ["e", 2], ["f", 1], ["c", 0], ["b", 0]]);
    expect(r.tried).toEqual([
      { order: 3, matched: ["a", "b", "c"], continuations: 1, added: 1 },
      { order: 2, matched: ["b", "c"], continuations: 3, added: 1 },
      { order: 1, matched: ["c"], continuations: 4, added: 1 },
      { order: 0, matched: [], continuations: 17, added: 2 },
    ]);
    expect(r.context).toEqual(["a", "b", "c"]);
    expect(r.sessions).toBe(5);
    expect(r.commands).toBe(17);
  });

  it("skips an unseen long context and starts at the longest one seen", () => {
    const r = rankNextCommands({ sessions: [["p", "q", "r"], ["q", "s"]], context: ["z", "q"] }, { k: 2 });
    expect(r.tried[0]).toEqual({ order: 2, matched: ["z", "q"], continuations: 0, added: 0 });
    expect(commands(r)).toEqual([["r", 1], ["s", 1]]);
    expect(r.suggestions[0]!.matched).toEqual(["q"]);
  });

  it("never counts across a session boundary", () => {
    const r = rankNextCommands({ sessions: [["a"], ["b"]], context: ["a"] }, { k: 3 });
    expect(r.tried[0]).toEqual({ order: 1, matched: ["a"], continuations: 0, added: 0 });
    expect(r.suggestions.every((s) => s.order === 0)).toBe(true);
  });

  it("honours maxOrder and k", () => {
    const sessions = [["a", "b", "c", "d"], ["b", "c", "e"], ["b", "c", "e"]];
    const r = rankNextCommands({ sessions, context: ["a", "b", "c"] }, { k: 1, maxOrder: 2 });
    expect(r.context).toEqual(["b", "c"]);
    expect(commands(r)).toEqual([["e", 2]]);
    expect(r.tried).toHaveLength(1);
  });

  it("breaks ties by overall frequency, then by name, whatever the input order", () => {
    // After "a": x, y and z each once. Overall y appears most, x and z tie and go by name.
    const sessions = [["a", "z"], ["a", "y"], ["a", "x"], ["y"], ["y"]];
    const r = rankNextCommands({ sessions, context: ["a"] }, { k: 3 });
    expect(commands(r)).toEqual([["y", 1], ["x", 1], ["z", 1]]);
    const again = rankNextCommands({ sessions: [...sessions].reverse(), context: ["a"] }, { k: 3 });
    expect(again.suggestions).toEqual(r.suggestions);
    expect(r.suggestions.map((s) => s.rank)).toEqual([1, 2, 3]);
  });

  it("gives each suggestion its evidence", () => {
    const sessions = [["create_view", "create_sheet", "place_viewport"], ["create_view", "create_sheet", "place_viewport"], ["create_view", "create_sheet", "create_text_note"]];
    const r = rankNextCommands({ sessions, context: ["create_view", "create_sheet"] }, { k: 3 });
    expect(r.suggestions[0]).toEqual({
      rank: 1, command: "place_viewport", order: 2, matched: ["create_view", "create_sheet"], count: 2, of: 3, share: 0.667,
      evidence: "After create_view → create_sheet, place_viewport came next 2 of 3 times.",
    });
    expect(r.suggestions[1]).toMatchObject({ command: "create_text_note", order: 2, count: 1, of: 3 });
    expect(r.suggestions[2]).toMatchObject({
      command: "create_sheet", order: 0, matched: [], count: 3, of: 9,
      evidence: "create_sheet is 3 of all 9 commands (no longer context matched).",
    });
  });

  it("defaults the context to the end of the last session", () => {
    const r = rankNextCommands({ sessions: [["a", "b"], ["c", "a"]] }, { k: 1 });
    expect(r.context).toEqual(["c", "a"]);
    expect(commands(r)).toEqual([["b", 1]]);
  });

  it("answers an empty history with no suggestions and a reason", () => {
    for (const sessions of [[], [[]], [[], []]]) {
      const r = rankNextCommands({ sessions });
      expect(r).toEqual({ suggestions: [], context: [], tried: [], sessions: 0, commands: 0, reason: "No commands to learn from." });
    }
  });

  it("refuses bad input in words", () => {
    expect(() => rankNextCommands({ sessions: [["a"]] }, { k: 0 })).toThrow(/k must be a whole number from 1 to 20/);
    expect(() => rankNextCommands({ sessions: [["a"]] }, { maxOrder: 4 })).toThrow(/maxOrder must be a whole number from 1 to 3/);
    expect(() => rankNextCommands({ sessions: [["a", ""]] })).toThrow(/sessions\[0\]\[1\] must be a command type/);
    expect(() => rankNextCommands({ sessions: "a" as never })).toThrow(/sessions must be a list/);
    expect(() => rankNextCommands({ sessions: [["a"]], context: [3] as never })).toThrow(/context\[0\] must be a command type/);
  });
});

const me = { id: "agent:pat:run-1", name: "Agent", kind: "agent" as const };
const other = { id: "person-secret-id-42", name: "Robin Example", kind: "human" as const };
let seq = 0;

function commit(head: ModelState, actor: typeof me | typeof other, command: unknown, prior: readonly Changeset[], clientSessionId?: string) {
  seq += 1;
  const d = planCommit(head, [], {
    idempotencyKey: `next-5283-${seq}`, baseRevision: head.revision, actor, command: commandSchema.parse(command), ...(clientSessionId ? { clientSessionId } : {}),
  }, () => "2027-01-02T00:00:00.000Z", prior);
  if (!d.ok) throw new Error(d.error.message);
  return { model: d.model, changeset: d.changeset };
}

const empty: ModelState = { modelId: "next-5283", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** Two of my sessions of level edits, the other person's saves in between, and one of mine undone. */
function story() {
  let head = empty;
  const log: Changeset[] = [];
  const save = (actor: typeof me | typeof other, command: unknown, session?: string) => {
    const c = commit(head, actor, command, log, session);
    head = c.model;
    log.push(c.changeset);
    return c.changeset.revision;
  };
  save(me, { type: "create_level", levelId: "l1", name: "L1", elevationMm: 0 }, "s1");
  save(me, { type: "update_level", levelId: "l1", name: "Level 1" }, "s1");
  save(other, { type: "create_level", levelId: "o1", name: "Theirs", elevationMm: 9000 }, "o");
  save(other, { type: "delete_elements", ids: ["o1"], policy: "refuse" }, "o");
  save(me, { type: "delete_elements", ids: ["l1"], policy: "refuse" }, "s1");
  save(me, { type: "create_level", levelId: "l2", name: "L2", elevationMm: 3000 }, "s2");
  save(me, { type: "create_level", levelId: "l3", name: "L3", elevationMm: 6000 }, "s2");
  save(me, { type: "update_level", levelId: "l2", name: "Level 2" }, "s2");
  const mistake = save(me, { type: "delete_elements", ids: ["l3"], policy: "refuse" }, "s2");
  save(me, { type: "undo", revision: mistake }, "s2");
  save(me, { type: "create_level", levelId: "l4", name: "L4", elevationMm: 9000 }, "s3");
  return { head, log };
}

async function runWith(head: ModelState, undo: ScriptUndoHistory | undefined, reads: { undo?: true }, body: (ctx: never) => unknown) {
  let out: unknown;
  const def = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) { out = body(ctx as never); ctx.report("done", true); } });
  const slice = sliceModel(head, def.manifest.reads, [], [], {}, undo ? { undo } : {});
  const result = await runScript(def, { slice, values: {}, scriptHash: "sha256:next-5283" });
  return { out, result };
}

describe("history.nextCommands (#5283)", () => {
  it("ranks only my own saves, without undone revisions, undo steps or anyone's id", async () => {
    const { head, log } = story();
    const { out } = await runWith(head, { actorId: me.id, history: log }, { undo: true }, (ctx) => history.nextCommands(ctx, { k: 3 }));
    const r = out as NextCommandsResult;
    // Sessions: [create_level, update_level, delete_elements], [create_level, update_level], [create_level].
    // The repeated create_level in s2 counts once; the undone delete and the undo are left out.
    expect(r.sessions).toBe(3);
    expect(r.commands).toBe(6);
    expect(r.context).toEqual(["create_level"]);
    expect(r.suggestions.map((s) => [s.command, s.order, s.count, s.of])).toEqual([
      ["update_level", 1, 2, 2],
      ["create_level", 0, 3, 6],
      ["delete_elements", 0, 1, 6],
    ]);
    const text = JSON.stringify(r);
    expect(text).not.toContain(other.id);
    expect(text).not.toContain(other.name);
    expect(text).not.toContain(me.id);
  });

  it("counts a script's save as the steps it sent, without the host's change note", async () => {
    const level = { type: "create_level", levelId: "b1", name: "B1", elevationMm: 0 };
    const batch = commit(empty, me, { type: "batch_edits", commands: [level, { type: "update_level", levelId: "b1", name: "Basement" }] }, [], "s1");
    // The host adds a record_determination step for a script's notes: it is bookkeeping, not the person's command.
    const noted = { ...batch.changeset, command: { ...batch.changeset.command, commands: [...(batch.changeset.command as { commands: unknown[] }).commands, { type: "record_determination", key: "script.change_note" }] } } as unknown as Changeset;
    const { out } = await runWith(batch.model, { actorId: me.id, history: [noted] }, { undo: true }, (ctx) => history.nextCommands(ctx, { k: 2 }));
    const r = out as NextCommandsResult;
    expect(r.commands).toBe(2);
    expect(r.context).toEqual(["create_level", "update_level"]);
    expect(JSON.stringify(r)).not.toContain("batch_edits");
    expect(JSON.stringify(r)).not.toContain("record_determination");
  });

  it("retains authored decisions and uses the newest commands even across large batches", async () => {
    const batch = commit(empty, me, { type: "create_level", levelId: "l1", name: "Floor", elevationMm: 0 }, [], "s1");
    const commands = Array.from({ length: 498 }, (_, i) => ({ type: i % 2 ? "update_level" : "create_level" }));
    const historyRows = Array.from({ length: 21 }, (_, i) => ({
      ...batch.changeset, revision: i + 1, command: { type: "batch_edits", commands: [
        ...commands, { type: "record_determination", key: "code.edition" },
        { type: "record_determination", key: "script.change_note" },
      ] },
    })) as unknown as Changeset[];
    const { out } = await runWith(batch.model, { actorId: me.id, history: historyRows }, { undo: true }, ctx => history.nextCommands(ctx));
    expect(out).toMatchObject({ truncated: true, commands: 10000, context: ["create_level", "update_level", "record_determination"] });
  });

  it("says why when none of my saves are in the history", async () => {
    const { head, log } = story();
    const { out } = await runWith(head, { actorId: "someone-else", history: log }, { undo: true }, (ctx) => history.nextCommands(ctx));
    expect(out).toMatchObject({ suggestions: [], commands: 0, reason: "None of your own saved commands are in the history this run read." });
  });

  it("ranks given sessions with no reads", async () => {
    const { out } = await runWith(empty, undefined, {}, (ctx) => history.nextCommands(ctx, { sessions: [["a", "b"], ["a", "b"]], context: ["a"], k: 1 }));
    expect((out as NextCommandsResult).suggestions).toEqual([
      { rank: 1, command: "b", order: 1, matched: ["a"], count: 2, of: 2, share: 1, evidence: "After a, b came next 2 of 2 times." },
    ]);
  });

  it("asks for reads.undo, and refuses a misspelled option", async () => {
    const missing = await runWith(empty, undefined, {}, (ctx) => history.nextCommands(ctx)).catch((e: unknown) => e);
    expect(String(missing instanceof Error ? missing.message : JSON.stringify(missing))).toMatch(/declare reads: \{ undo: true \}/);
    const typo = await runWith(empty, undefined, {}, (ctx) => history.nextCommands(ctx, { kk: 2 } as never)).catch((e: unknown) => e);
    expect(String(typo instanceof Error ? typo.message : JSON.stringify(typo))).toMatch(/kk/);
  });
});
