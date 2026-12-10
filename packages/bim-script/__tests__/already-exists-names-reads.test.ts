/**
 * @jest-environment node
 *
 * Idea #243 from Mike's idea bank: a refusal names the real cause. A script
 * that makes walls but doesn't list "wall" in `reads.kinds` runs once, then
 * on its second run is refused "w-1 already exists; choose a new id". The run
 * never saw w-1: its slice left walls out. The check now says so, and names
 * what to add to the reads.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { checkScriptOutput, defineScript, runScript, sliceModel, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

function modelWithLevel(): ModelState {
  const empty: ModelState = { modelId: "already-exists-reads", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

const wall: Command = { type: "create_element", elementId: "w-1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } } as Command;

function wallScript(reads: ScriptReads) {
  return defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => ctx.edit(wall) });
}

async function runOn(model: ModelState, reads: ScriptReads) {
  const script = wallScript(reads);
  const slice = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES);
  const output = (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:already-exists-reads" }))) as ScriptOutput;
  return { slice, output, check: withFeatures(() => checkScriptOutput(model, output, { features: SERVER_FEATURES, slice })) };
}

async function secondRun(reads: ScriptReads) {
  const first = await runOn(modelWithLevel(), reads);
  if (first.output.kind !== "edits") throw new Error("expected edits");
  let model = modelWithLevel();
  for (const batch of first.output.batches) {
    const done = withFeatures(() => executeCommand(model, batch));
    if (!done.ok) throw new Error(done.error.message);
    model = done.model;
  }
  return runOn(model, reads);
}

function refusedMessage(check: ReturnType<typeof checkScriptOutput>): string {
  if (check.kind !== "edits") throw new Error("expected an edits check");
  const batch = check.batches.find((b) => b.status === "refused");
  if (batch?.status !== "refused") throw new Error("expected a refused batch");
  return batch.message;
}

describe("an 'already exists' refusal says when the script's reads hid the element", () => {
  it("names the kind missing from reads.kinds on the second run", async () => {
    const { check } = await secondRun({ levels: true });
    expect(check.ok).toBe(false);
    const message = refusedMessage(check);
    expect(message).toContain("w-1 already exists; choose a new id.");
    expect(message).toBe(
      `Step 1 of 1 (create element): w-1 already exists; choose a new id. This script's reads don't bring "wall" elements, so the run couldn't see that w-1 is already on the model. To let the script find it (and skip or change it) instead of making it again, add "wall" to reads.kinds; or choose a new id.`,
    );
    if (check.kind === "edits") expect(check.batches[0]).toMatchObject({ kernel_code: "already_exists", element_ids: ["w-1"] });
  });

  it("says nothing more when the script could see the element", async () => {
    // With walls in its reads, the script's own edit is refused in the run, before any check, in the kernel's words.
    await expect(secondRun({ levels: true, kinds: ["wall"] })).rejects.toThrow("Step 1 (create_element) was refused: w-1 already exists; choose a new id");
    // A check given no slice keeps the kernel's words as they were.
    const model = modelWithLevel();
    const done = withFeatures(() => executeCommand(model, wall));
    if (!done.ok) throw new Error(done.error.message);
    const output = { kind: "edits", label: "A second w-1", steps: 1, batches: [{ type: "batch_edits", label: "A second w-1", commands: [wall] }] };
    const message = refusedMessage(withFeatures(() => checkScriptOutput(done.model, output, { features: SERVER_FEATURES })));
    expect(message).not.toContain("reads");
  });
});
