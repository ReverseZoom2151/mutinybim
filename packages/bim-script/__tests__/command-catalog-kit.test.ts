/**
 * @jest-environment node
 *
 * branches.commandCatalog (#5283 slice 5): the kernel's command catalog, read
 * from a script. The worked example labels your own saved revisions with a
 * verb and a target and never reports another person's. Fails on main: the
 * function and the example did not exist.
 */
import { COMMAND_CATALOG, DEFAULT_SETTINGS, commandSchema, planCommit, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import { branches, defineScript, runScript, sliceModel, type ScriptUndoHistory } from "../src/index";
import example from "../examples/command-catalog";

const agent = { id: "agent:pat:run-1", name: "Agent", kind: "agent" as const };
const pat = { id: "pat", name: "Pat", kind: "human" as const };
let seq = 0;

function commit(head: ModelState, actor: typeof agent | typeof pat, command: unknown): { model: ModelState; changeset: Changeset } {
  seq += 1;
  const d = planCommit(head, [], { idempotencyKey: `catalog-${seq}`, baseRevision: head.revision, actor, command: commandSchema.parse(command) }, () => "2027-01-02T00:00:00.000Z");
  if (!d.ok) throw new Error(d.error.message);
  return { model: d.model, changeset: d.changeset };
}

const empty: ModelState = { modelId: "catalog-5283", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

/** Rev 1: Pat adds a level. Rev 2: the agent deletes it. Rev 3: the agent adds another. Rev 4: Pat renames that one. */
function story() {
  const r1 = commit(empty, pat, { type: "create_level", levelId: "lvl-pat", name: "Pat's level", elevationMm: 0 });
  const r2 = commit(r1.model, agent, { type: "delete_elements", ids: ["lvl-pat"], policy: "refuse" });
  const r3 = commit(r2.model, agent, { type: "create_level", levelId: "lvl-agent", name: "Agent level", elevationMm: 3000 });
  const r4 = commit(r3.model, pat, { type: "update_level", levelId: "lvl-agent", name: "Renamed by Pat" });
  return { head: r4.model, history: [r1.changeset, r2.changeset, r3.changeset, r4.changeset] };
}

async function run(def: ReturnType<typeof defineScript>, head: ModelState, undo?: ScriptUndoHistory) {
  const slice = sliceModel(head, def.manifest.reads, [], [], {}, undo ? { undo } : {});
  return runScript(def, { slice, values: {}, scriptHash: "sha256:command-catalog-5283" });
}

describe("branches.commandCatalog", () => {
  it("lists every kernel command with its verb and target, the same as the kernel's catalog", async () => {
    let catalog: ReturnType<typeof branches.commandCatalog> | undefined;
    const def = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        const first = branches.commandCatalog(ctx);
        // A script that changes what it got back changes nothing for the next call.
        (first.commands as unknown as { verb: string }[])[0]!.verb = "changed";
        (first.targets as unknown as string[]).length = 0;
        catalog = branches.commandCatalog(ctx);
        ctx.report("rows", catalog.commands.length);
      },
    });
    const out = await run(def, empty);
    if (!catalog) throw new Error("the script did not read the catalog");
    expect(catalog.commands).toEqual(COMMAND_CATALOG.map(({ type, verb, target }) => ({ type, verb, target })));
    expect(catalog.targets.length).toBeGreaterThan(0);
    expect(catalog.verbs.reduce((n, v) => n + v.commands, 0)).toBe(COMMAND_CATALOG.length);
    expect(catalog.verbs.find((v) => v.verb === "view-state")).toMatchObject({ meaning: expect.stringMatching(/shown or printed/) });
    expect(out.kind).toBe("edits");
  });

  it("takes no options and needs the script context", async () => {
    const withOptions = defineScript({
      kind: "layout",
      reads: {},
      parameters: {},
      run(ctx) {
        (branches.commandCatalog as (...args: unknown[]) => unknown)(ctx, { verb: "move" });
      },
    });
    await expect(run(withOptions, empty)).rejects.toThrow(/branches\.commandCatalog\(ctx\) takes no options/);
    expect(() => (branches.commandCatalog as (...args: unknown[]) => unknown)()).toThrow(/ctx/);
  });

  it("the example labels only your own saved revisions, newest first", async () => {
    const { head, history } = story();
    const out = await run(example, head, { actorId: agent.id, history });
    const value = (label: string) => out.report?.find((r) => r.label === label)?.value;
    expect(value("My saved revisions, labelled")).toEqual([
      { revision: 3, command: "create_level", verb: "create", target: "level", undone: false },
      { revision: 2, command: "delete_elements", verb: "delete", target: "element", undone: false },
    ]);
    expect(value("My saves by verb")).toEqual(["create: 1", "delete: 1"]);
    expect(value("For example")).toEqual(["move_wall: move wall", "add_question: create question", "set_view_crop: view-state view", "create_text_note: annotate text-note"]);
    const text = JSON.stringify(out.report);
    expect(text).not.toMatch(/\bpat\b|Pat|update_level/);
    expect(out.kind).toBe("edits");
  });

  it("the example says so when the history this run read has none of yours", async () => {
    const out = await run(example, empty, { actorId: agent.id, history: [] });
    expect(out.report?.find((r) => r.label === "My saved revisions")?.value).toBe("None in the history this run read.");
  });
});
