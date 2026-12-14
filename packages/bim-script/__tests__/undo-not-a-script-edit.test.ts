/**
 * @jest-environment node
 *
 * Idea #143 from Mike's idea bank, first slice: undo discovery. Searching the
 * reference for "undo" offered `ctx.edit({ type: "undo", … })`. A script that
 * sent it ran, then failed at preview with a message about the history ("not
 * in the recent history"), even for the latest saved revision: the kernel
 * refuses undo inside a batch, and every script step is in one. Now the kit
 * doesn't offer undo, and a script that sends it is told plainly that undo
 * isn't a script edit and what to do instead.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { commandFields, defineScript, parseScriptOutput, runScript, scriptCommands, searchReference, sliceModel } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

/** A model whose latest change (revision 1) made a level. */
function savedModel(): ModelState {
  const empty: ModelState = { modelId: "undo-discovery", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

const PLAIN = `"undo" isn't a script edit`;

describe("undo is not offered as a script edit, and sending one says why", () => {
  it("the reference doesn't offer an undo command", () => {
    expect(scriptCommands().map((c) => c.type)).not.toContain("undo");
    expect(commandFields("undo")).toBeNull();
    const hits = searchReference("undo", 20);
    expect(hits.filter((h) => h.kind === "command").map((h) => h.name)).not.toContain("undo");
  });

  it("a script that sends undo stops at that step with the plain reason", async () => {
    const model = savedModel();
    const script = defineScript({ kind: "layout", reads: { levels: true }, parameters: {}, run: (ctx) => ctx.edit({ type: "undo", revision: 1 } as never) });
    const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
    const run = withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:undo-discovery" }));
    await expect(run).rejects.toThrow(`Step 1: ${PLAIN}`);
    await expect(run).rejects.not.toThrow(/history/);
  });

  it("a runner's output holding undo is refused with the same words before any preview", () => {
    const output = { kind: "edits", label: "Take it back", steps: 1, batches: [{ type: "batch_edits", label: "Take it back", commands: [{ type: "undo", revision: 1 }] }] };
    expect(() => parseScriptOutput(output)).toThrow(PLAIN);
    expect(() => parseScriptOutput(output)).toThrow(/author undoes it in the editor/);
  });
});
