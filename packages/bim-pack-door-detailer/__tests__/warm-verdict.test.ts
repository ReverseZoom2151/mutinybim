/**
 * @jest-environment node
 *
 * MAG-1's design verdict explores 35,184 states (about 0.3 s), several times the 50 ms an edit's lint block may take.
 * The add-on registers precomputed default-timer verdicts at load. The first
 * edit must work before an idle callback and before a runtime MAG-1 lookup.
 */
import { withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LINT_BUDGET_MS, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { exactVerdict } from "../src/exact-verdict";
import { MAG1_VERDICTS } from "../src/mag1-verdicts.generated";
import { precomputed } from "../src/check-door";
import { RULE_IDS, MAG1_SWITCHES, modelVerdict, OPENING_MODELS } from "../src";
import { apply, detailerSet, door, emptyModel, level, saveDetailing, saveSet, setValues, wall } from "./helpers/model";

const set = detailerSet();
const OURS = new Set<string>(Object.values(RULE_IDS));

/** Two doors with their sets and detailings saved but not yet assigned: D-1 for STR-1, D-2 for MAG-1 as designed. */
const base: ModelState = apply(set, emptyModel("door-detailer-warm"), [
  level,
  wall("W-1", 0),
  wall("W-2", 1),
  door("D-1", "W-1"),
  door("D-2", "W-2"),
  saveSet("HW-1"),
  saveDetailing("HW-1"),
  saveSet("HW-2", { electrifiedLock: "fail_safe", egressSide: "held_when_locked" }),
  saveDetailing("HW-2", { opening: "MAG-1", exitSwitchInput: "lock_power" }),
]);

/** Assign a door its set: the edit that makes the detailer check it. */
const assign = (before: ModelState, doorId: string, setId: string) => {
  const after = apply(set, before, [setValues([doorId], { "openings.hardware_set": setId })]);
  return { before, after, changedIds: [doorId] };
};

describe("MAG-1's design verdict is warmed when the add-on loads", () => {
  it("the first edit that wires a door as MAG-1 is designed gets its lint block within the budget, and it is clean", () => {
    withPackSet(set, () => {
      const engine = new LintEngine();
      engine.build(base);
      // One cheap STR-1 edit first, so the engine's own first-run cost isn't what is measured.
      const str1 = assign(base, "D-1", "HW-1");
      expect(lintEdit(engine, { ...str1, options: { config: DEFAULT_LINT_CONFIG } }).status).toBe("ok");
      const mag1 = assign(str1.after, "D-2", "HW-2");
      const block = lintEdit(engine, { ...mag1, options: { config: DEFAULT_LINT_CONFIG } });
      expect([block.status, block.reason, block.ms <= LINT_BUDGET_MS]).toEqual(["ok", undefined, true]);
      expect(block.new.filter((f) => OURS.has(f.rule))).toEqual([]);
    });
  });
});

describe("MAG-1 prepared verdicts", () => {
  it("checks every switch combination against an independent full exploration", () => {
    expect(MAG1_VERDICTS).toHaveLength(2 ** MAG1_SWITCHES.length);
    const masks = new Set<string>();
    for (const row of MAG1_VERDICTS) {
      masks.add(MAG1_SWITCHES.map(k => Number(row.constants[k])).join(""));
      const reordered = Object.fromEntries(Object.entries(row.constants).reverse());
      expect(modelVerdict("MAG-1", reordered)).toBe(row);
      expect(row).toEqual(exactVerdict("MAG-1", row.constants));
      expect(Object.isFrozen(row.violations)).toBe(true);
    }
    expect(masks.size).toBe(2 ** MAG1_SWITCHES.length);
  }, 120_000);

  it("never substitutes a prepared result for different timers and survives runtime cache eviction", () => {
    const design = OPENING_MODELS["MAG-1"].design;
    const pre = modelVerdict("MAG-1", design);
    const different = modelVerdict("MAG-1", { ...design, PushTicks: 1 });
    expect(precomputed(different)).toBe(false);
    expect(different.distinct).not.toBe(pre.distinct);
    for (let i = 0; i < 65; i++) {
      modelVerdict("STR-1", { ...OPENING_MODELS["STR-1"].design, StrikeTime: 1 + i % 10, EntryWindow: 1 + Math.floor(i / 10) });
    }
    expect(modelVerdict("MAG-1", design)).toBe(pre);
    expect(precomputed(pre)).toBe(true);
  });
});
