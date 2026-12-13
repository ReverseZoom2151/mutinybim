/**
 * @jest-environment node
 *
 * MAG-1's design verdict explores 35,184 states (about 0.3 s), several times the 50 ms an edit's lint block may take.
 * Loading the add-on warms that verdict once the host goes idle (#378 in the idea bank), so the first edit that wires a
 * door as MAG-1 is designed gets its lint block in budget instead of a skipped one. Made-up doors and sets only.
 *
 * This file must stay the only one here that times a cold MAG-1 edit: jest gives each file its own module registry, so
 * its verdict cache starts empty, and the only MAG-1 verdict here is the one the edit below asks for.
 */
import { withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LINT_BUDGET_MS, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { RULE_IDS } from "../src";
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
  it("the first edit that wires a door as MAG-1 is designed gets its lint block within the budget, and it is clean", async () => {
    // The host goes idle after loading the add-on: the warm-up scheduled at load runs now.
    await new Promise((resolve) => setTimeout(resolve, 0));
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
