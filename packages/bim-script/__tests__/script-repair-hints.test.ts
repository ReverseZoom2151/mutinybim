/**
 * @jest-environment node
 *
 * Opt-in repair hints for two known refusals (backlog H31). A script that asks
 * `scriptRefusalOf(err, { repairHint: true })` gets one fixed next step for
 * already_exists and element_not_found, naming the saved revision the script
 * read. Nothing retries, guesses a value or edits on the script's behalf, and
 * without the option the refusal reads exactly as before.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, runScript, scriptRefusalOf, sliceModel, units, type ScriptContext } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);

/** Level L1 and one wall, saved at revision 7. */
function savedModel(): ModelState {
  let model: ModelState = { modelId: "repair-hints", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const command of [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "w-1", kind: "wall", levelId: "L1", size: { thicknessMm: 150 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 3000, y: 0 } } },
  ] as const) {
    const made = withFeatures(() => executeCommand(model, command as never));
    if (!made.ok) throw new Error(made.error.message);
    model = made.model;
  }
  return { ...model, revision: asRevision(7) };
}

async function caught(body: (ctx: ScriptContext) => void, reads: ScriptReads, model = savedModel()): Promise<unknown> {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: (ctx) => body(ctx) });
  try {
    await withFeatures(() => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:repair-hints" }));
  } catch (err) {
    return err;
  }
  throw new Error("The script was expected to stop, and it ran.");
}

describe("script-repair-hints: one fixed next step for a known refusal, only when asked", () => {
  it("a taken ID: use_fresh_id at the saved revision the script read", async () => {
    const model = savedModel();
    const err = await caught((ctx) => ctx.edit({ type: "create_level", levelId: "L1", name: "Again", elevationMm: 3000 }), { levels: true }, model);
    expect(scriptRefusalOf(err, { repairHint: true })).toEqual({
      kernel_code: "already_exists",
      element_ids: ["L1"],
      repair_hint: {
        action: "use_fresh_id",
        element_ids: ["L1"],
        revision: model.revision,
        text: `"L1" already exists at revision ${model.revision}. Make a new ID with ctx.id() and edit once more, or edit the existing element instead.`,
      },
    });
  });

  it("an ID the model has but the script does not read: add_to_reads", async () => {
    const err = await caught((ctx) => ctx.edit({ type: "move_elements", ids: ["w-1"], delta: { x: 100, y: 0 } }), { levels: true });
    const hint = scriptRefusalOf(err, { repairHint: true })?.repair_hint;
    expect(hint?.action).toBe("add_to_reads");
    expect(hint?.element_ids).toEqual(["w-1"]);
    expect(hint?.text).toBe(`"w-1" is outside what this script reads at revision 7. Add the ID to reads.ids and run the script again.`);
  });

  it("an ID the script reads but the model does not have: check_id, with no guessed replacement", async () => {
    const err = await caught((ctx) => ctx.edit({ type: "move_elements", ids: ["w-9"], delta: { x: 100, y: 0 } }), { levels: true, ids: ["w-9"] });
    expect(scriptRefusalOf(err, { repairHint: true })?.repair_hint).toEqual({
      action: "check_id",
      element_ids: ["w-9"],
      revision: 7,
      text: `"w-9" is not in the model at revision 7. Check the ID against ctx.model; do not guess a replacement.`,
    });
  });

  it("without the option, and for any other refusal, the result is unchanged", async () => {
    const taken = await caught((ctx) => ctx.edit({ type: "create_level", levelId: "L1", name: "Again", elevationMm: 3000 }), { levels: true });
    expect(scriptRefusalOf(taken)).toEqual({ kernel_code: "already_exists", element_ids: ["L1"] });
    expect(scriptRefusalOf(taken, { repairHint: false })).toEqual({ kernel_code: "already_exists", element_ids: ["L1"] });
    const misfit = await caught((ctx) => {
      const walls = building.walls(ctx, { level: "L1", points: [{ x: units.ft(0), y: units.ft(20) }, { x: units.ft(10), y: units.ft(20) }], thickness: units.in(6), height: units.ft(9) });
      building.door(ctx, { wall: walls.element(1), along: units.ft(9.5), width: units.in(36) });
    }, { levels: true, kinds: ["wall", "opening"] });
    const refusal = scriptRefusalOf(misfit, { repairHint: true });
    expect(refusal?.kernel_code).toBe("invalid_value");
    expect(refusal).not.toHaveProperty("repair_hint");
  });

  it("a caught hint changes nothing by itself: the script chooses the next edit", async () => {
    const script = defineScript({
      kind: "layout",
      reads: { levels: true },
      parameters: {},
      run(ctx) {
        try {
          ctx.edit({ type: "create_level", levelId: "L1", name: "Roof", elevationMm: 9000 });
        } catch (err) {
          ctx.report("hint", scriptRefusalOf(err, { repairHint: true })?.repair_hint?.action ?? "none");
        }
      },
    });
    const out = await withFeatures(() => runScript(script, { slice: sliceModel(savedModel(), script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:repair-hints" }));
    if (out.kind !== "edits") throw new Error("A layout script returns edits.");
    expect(out.steps).toBe(0);
    expect(out.report).toEqual([{ label: "hint", value: "use_fresh_id" }]);
  });
});
