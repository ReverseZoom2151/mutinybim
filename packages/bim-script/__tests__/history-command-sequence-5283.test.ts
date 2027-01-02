/**
 * @jest-environment node
 *
 * #5283 slice 1: `history.commandSequence` turns the history `reads: { undo }`
 * gave a run into the caller's own sessions of commands. Synthetic history
 * only: undo rows and the saves they took back are left out, repeats fold into
 * a count, sessions split on a session change or a long gap, and no other
 * actor's id, name or session comes out.
 */
import { DEFAULT_SETTINGS, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, history, runScript, sliceModel, type CommandSequence, type CommandSequenceSpec, type ScriptUndoHistory } from "../src/index";

const me = { id: "agent:me:run-7", name: "My agent", kind: "agent" as const };
const other = { id: "human:colleague-42", name: "Colleague Name", kind: "human" as const };
const T0 = Date.parse("2026-12-20T09:00:00.000Z");

interface Row {
  readonly by?: typeof me | typeof other;
  readonly command: Record<string, unknown> & { readonly type: string };
  /** Minutes after T0. */
  readonly min: number;
  readonly session?: string;
}

/** Minimal changesets, revisions 1.. in order: only what the sequence reads. */
function story(rows: readonly Row[]): Changeset[] {
  return rows.map((row, i) => ({
    revision: i + 1,
    baseRevision: i,
    idempotencyKey: `seq-5283-${i + 1}`,
    actor: row.by ?? me,
    command: row.command,
    elements: [],
    readSet: {},
    authored: [],
    intents: [],
    rebased: false,
    committedAt: new Date(T0 + row.min * 60_000).toISOString(),
    ...(row.session !== undefined ? { clientSessionId: row.session } : { clientSessionId: "session-mine-A" }),
  }) as unknown as Changeset);
}

const level = (id: string) => ({ type: "create_level", levelId: id, name: id, elevationMm: 0 });
const rename = (name: string) => ({ type: "rename_view", viewId: "v1", name });
const script = (label?: string) => ({ type: "batch_edits", ...(label ? { label } : {}), commands: [level("x")] });
const empty: ModelState = { modelId: "seq-5283", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function sequence(undo: ScriptUndoHistory | undefined, spec?: CommandSequenceSpec, reads: { undo?: true } = { undo: true }): Promise<CommandSequence> {
  const def = defineScript({
    kind: "layout",
    reads,
    parameters: {},
    run(ctx) {
      ctx.report("sequence", history.commandSequence(ctx, spec));
    },
  });
  const slice = sliceModel(empty, def.manifest.reads, [], [], {}, undo ? { undo } : {});
  const out = await runScript(def, { slice, values: {}, scriptHash: "sha256:seq-5283" });
  return out.report?.[0]?.value as CommandSequence;
}

const steps = (s: CommandSequence) => s.sessions.map((session) => session.steps.map((st) => `${st.command}${st.label ? `:${st.label}` : ""}x${st.count}`));

describe("history.commandSequence (#5283)", () => {
  it("never counts a surviving tail of an undone import in a bounded read", async () => {
    const h = story([
      { command: { type: "import_elements", startsImport: true }, min: 0 },
      { command: { type: "import_elements" }, min: 1 },
      { command: { type: "batch_documents" }, min: 2 },
      { command: { type: "undo", revision: 1, wholeImport: true }, min: 3 },
      { command: { type: "undo", revision: 4 }, min: 4 },
    ]);
    const history = h.slice(2, 4);
    await expect(sequence({ actorId: me.id, history })).rejects.toThrow(/history is incomplete/);
    const resolved = await sequence({ actorId: me.id, history, cancelledInWindow: [3] });
    expect(resolved).toMatchObject({ fromRevision: 3, saves: 0, leftOut: { undo: 1, undone: 1 } });
    expect(steps(await sequence({ actorId: me.id, history: h.slice(2) }))).toEqual([["batch_documentsx1"]]);
  });

  it("leaves out an undo and the save it took back, and counts both", async () => {
    const h = story([
      { command: level("a"), min: 0 },
      { command: level("b"), min: 1 },
      { command: { type: "undo", revision: 2 }, min: 2 },
      { command: rename("c"), min: 3 },
    ]);
    const s = await sequence({ actorId: me.id, history: h });
    expect(steps(s)).toEqual([["create_levelx1", "rename_viewx1"]]);
    expect(s.saves).toBe(2);
    expect(s.leftOut).toEqual({ undo: 1, undone: 1, unreadable: 0 });
    expect(s.sessions[0]!.steps.map((st) => st.revisions)).toEqual([[1], [4]]);
    expect(s.fromRevision).toBe(1);
  });

  it("brings a save back when its undo is undone (a redo), and leaves both undo rows out", async () => {
    const h = story([
      { command: level("a"), min: 0 },
      { command: rename("b"), min: 1 },
      { command: { type: "undo", revision: 2 }, min: 2 },
      { command: { type: "undo", revision: 3 }, min: 3 },
    ]);
    const s = await sequence({ actorId: me.id, history: h });
    expect(steps(s)).toEqual([["create_levelx1", "rename_viewx1"]]);
    expect(s.leftOut).toEqual({ undo: 2, undone: 0, unreadable: 0 });
  });

  it("folds repeats in a row into one step with a count, but not across a different label", async () => {
    const h = story([
      { command: rename("1"), min: 0 },
      { command: rename("2"), min: 1 },
      { command: rename("3"), min: 2 },
      { command: script("Place diffusers"), min: 4 },
      { command: script("Place diffusers"), min: 5 },
      { command: script("Tag diffusers"), min: 6 },
      { command: script(), min: 7 },
      { command: rename("4"), min: 10 },
    ]);
    const s = await sequence({ actorId: me.id, history: h });
    expect(steps(s)).toEqual([["rename_viewx3", "batch_edits:Place diffusersx2", "batch_edits:Tag diffusersx1", "batch_editsx1", "rename_viewx1"]]);
    const [first, placed, , , last] = s.sessions[0]!.steps;
    expect(first).toMatchObject({ revisions: [1, 2, 3], at: "2026-12-20T09:00:00.000Z", lastAt: "2026-12-20T09:02:00.000Z", gapSeconds: null });
    // Gaps run from the end of the step before.
    expect(placed!.gapSeconds).toBe(120);
    expect(last!.gapSeconds).toBe(180);
    expect(s.sessions[0]).toMatchObject({ startedBy: "first", saves: 8, startedAt: "2026-12-20T09:00:00.000Z", endedAt: "2026-12-20T09:10:00.000Z" });
  });

  it("starts a new session on a session change and after a gap longer than gapMinutes, never folding across one", async () => {
    const h = story([
      { command: rename("1"), min: 0 },
      { command: rename("2"), min: 30 }, // exactly the gap: same session
      { command: rename("3"), min: 61 }, // 31 minutes later: a new session
      { command: rename("4"), min: 62, session: "session-mine-B" },
      { command: level("a"), min: 63, session: "session-mine-B" },
    ]);
    const s = await sequence({ actorId: me.id, history: h });
    expect(s.sessions.map((x) => x.startedBy)).toEqual(["first", "gap", "session"]);
    expect(steps(s)).toEqual([["rename_viewx2"], ["rename_viewx1"], ["rename_viewx1", "create_levelx1"]]);
    expect(s.sessions[2]!.steps.map((st) => st.gapSeconds)).toEqual([null, 60]);
    expect(s.gapMinutes).toBe(30);

    const wide = await sequence({ actorId: me.id, history: h }, { gapMinutes: 45 });
    expect(wide.sessions.map((x) => x.startedBy)).toEqual(["first", "session"]);
    expect(steps(wide)).toEqual([["rename_viewx3"], ["rename_viewx1", "create_levelx1"]]);
  });

  it("reads only the caller's own saves and never outputs anyone's id, name or session", async () => {
    const h = story([
      { command: rename("1"), min: 0 },
      { by: other, command: level("theirs"), min: 1, session: "session-theirs" },
      { by: other, command: { type: "undo", revision: 2 }, min: 2, session: "session-theirs" },
      { command: rename("2"), min: 3 },
      { by: other, command: script("Their script"), min: 4, session: "session-theirs" },
    ]);
    const s = await sequence({ actorId: me.id, history: h });
    // Another actor's save between two of mine neither breaks my repeat nor shows up.
    expect(steps(s)).toEqual([["rename_viewx2"]]);
    expect(s.leftOut).toEqual({ undo: 0, undone: 0, unreadable: 0 });
    const json = JSON.stringify(s);
    for (const secret of [other.id, other.name, "colleague", "session-theirs", "Their script", me.id, me.name, "session-mine-A"]) expect(json).not.toContain(secret);
    await expect(sequence({ actorId: me.id, history: h }, { actor: "human" } as never)).rejects.toThrow(/reads only your own saves/);
  });

  it("is empty on a host that read no history, or none of it yours, and says where the read began", async () => {
    expect(await sequence(undefined)).toEqual({ sessions: [], saves: 0, leftOut: { undo: 0, undone: 0, unreadable: 0 }, gapMinutes: 30, fromRevision: null });
    const theirs = story([{ by: other, command: level("a"), min: 0 }, { by: other, command: level("b"), min: 1 }]);
    const s = await sequence({ actorId: me.id, history: theirs.slice(1) });
    expect(s).toMatchObject({ sessions: [], saves: 0, fromRevision: 2 });
  });

  it("counts a row of the caller's without a readable command as unreadable instead of failing", async () => {
    const h = story([{ command: rename("1"), min: 0 }, { command: rename("2"), min: 1 }]);
    const broken = { ...h[1]!, command: undefined } as unknown as Changeset;
    const s = await sequence({ actorId: me.id, history: [h[0]!, broken] });
    expect(steps(s)).toEqual([["rename_viewx1"]]);
    expect(s.leftOut.unreadable).toBe(1);
  });

  it("refuses without reads.undo, on a refused read, and with a bad gap", async () => {
    await expect(sequence(undefined, undefined, {})).rejects.toThrow(/declare reads: \{ undo: true \}/);
    await expect(sequence({ refused: "History is not available on this branch." })).rejects.toThrow(/History is not available/);
    for (const gapMinutes of [0, -1, Number.NaN, 10_081]) {
      await expect(sequence({ actorId: me.id, history: [] }, { gapMinutes })).rejects.toThrow(/gapMinutes must be/);
    }
    await expect(sequence({ actorId: me.id, history: [] }, { gapMinute: 5 } as never)).rejects.toThrow(/Unknown history.commandSequence option "gapMinute" \(did you mean "gapMinutes"\?\)/);
  });
});
