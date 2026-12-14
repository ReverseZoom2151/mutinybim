/**
 * @jest-environment node
 *
 * The Showcase through the opt-in route (#447): the seed given Openings and this add-on adds the nine example doors,
 * and lint gives exactly the findings each door is there to show. All values are made up.
 */
import { runPackLint } from "@permitzip/bim-pack";
import { modelSetupOf } from "@permitzip/bim-kernel";
import { DOOR_DETAILER_READS } from "../src/reads";
import { FINDING_REPLAY } from "../src/finding-replay";
import { PackSet, WHOLE_MODEL_READ_SCOPE, withPackSet } from "@permitzip/bim-kernel/packs";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { addOnPack as OPENINGS } from "bim-pack-openings";
import { DETAILER_SHOWCASE_DOORS, PACK_ID, PACK_VERSION, RULE_IDS, addOnPack } from "../src";

const OURS = new Set<string>(Object.values(RULE_IDS));

describe("the Door detailer Showcase doors", () => {
  const model = createShowcaseDemoModel("dd-showcase", { optIn: [OPENINGS, addOnPack] });
  const findings = runPackLint(model, PackSet.create([OPENINGS, addOnPack]));

  it("pins the add-on beside Openings and adds the nine doors", () => {
    expect(modelSetupOf(model).pins).toEqual(expect.arrayContaining([{ id: PACK_ID, version: PACK_VERSION }]));
    for (const [n, mark] of [[1, "DD-1"], [2, "DD-2"], [3, "DD-3"], [4, "DD-4"], [5, "DD-5"], [6, "DD-6"], [7, "DD-7"], [8, "DD-8"], [9, "DD-9"]] as const) {
      expect(model.elements[`dd-door-${n}`]).toMatchObject({ kind: "opening", mark });
      expect(DETAILER_SHOWCASE_DOORS[mark]).toBeTruthy();
    }
  });

  it("keeps every Detailer finding exact, including the single MAG-1 error on DD-6", () => {
    const ours = findings.filter((f) => OURS.has(f.rule));
    expect(ours.map((f) => [f.rule, f.severity])).toEqual(Array(5).fill([RULE_IDS.egressModel, "error"]));
    expect(ours.map((f) => [f.elementIds, f.message])).toEqual([
      [["dd-door-1"], "DD-1: STR-1 model fails AuthorizedRelease (strike released without a card or inside exit) in 2 steps: outside plate, controller releases strike; set dd-hw-1."],
      [["dd-door-3"], "DD-3: STR-1 model fails NoFalseForcedDoorAlarm (forced-door alarm on a normal exit) in 1 step: inside exit; set dd-hw-3."],
      [["dd-door-4"], "DD-4: CLS-1 model fails LockdownBlocksElectricalEntry (outside lever unlocked in lockdown) in 2 steps: lockdown, card; set dd-hw-4."],
      [["dd-door-6"], "DD-6: MAG-1 model fails FireRelease (mag lock stays powered in a fire alarm) in 1 step: fire alarm; set dd-hw-6."],
      [["dd-door-8"], "DD-8: DLY-1 model fails ReleaseByDeadline in 31 steps: exit device pushed, 0.5 s passes 30 times; set dd-hw-8."],
    ]);
    expect(ours.some((f) => f.elementIds.includes("dd-door-9"))).toBe(false);
    for (const id of ["dd-door-2", "dd-door-5", "dd-door-7"]) {
      expect(findings.filter((f) => f.elementIds.includes(id))).toEqual([]);
    }
    expect(findings.filter((f) => f.elementIds.includes("dd-door-6"))).toHaveLength(1);
  });

  it.each([
    ["dd-door-1", "STR-1", 3],
    ["dd-door-3", "STR-1", 2],
    ["dd-door-4", "CLS-1", 3],
    ["dd-door-6", "MAG-1", 2],
    ["dd-door-8", "DLY-1", 32],
  ] as const)("replays the complete witness behind the compact summary on %s", (elementId, opening, count) => {
    const current = findings.find(f => f.rule === RULE_IDS.egressModel && f.elementIds.includes(elementId))!;
    const result = withPackSet(PackSet.create([OPENINGS, addOnPack]), () =>
      FINDING_REPLAY.run(model, { elementId, rule: current.rule, subject: current.subject }, WHOLE_MODEL_READ_SCOPE));
    expect(result).toMatchObject({ opening, nativeSwing: true });
    const { frames } = result as { frames: Array<{ index: number; open: boolean; state: Record<string, unknown> }> };
    expect(frames).toHaveLength(count);
    frames.forEach(({ index, state, open }, n) => {
      // The index identifies a graph node. It need not match playback order.
      expect(Number.isInteger(index)).toBe(true);
      expect(index).toBeGreaterThanOrEqual(0);
      if (n > 0) expect(index).not.toBe(frames[n - 1]!.index);
      const key = opening === "MAG-1" ? "doorClosed" : "doorOpen";
      expect(typeof state[key]).toBe("boolean");
      expect(open).toBe(key === "doorClosed" ? !state[key] : state[key]);
    });
    if (opening === "DLY-1") {
      expect(frames[1]!.state.delayLeft).toBe(60);
      expect(frames[31]!.state.delayLeft).toBe(30);
    }
  }, 120_000);

  it("requires the same source scope for summaries, verdict provenance and replay", () => {
    for (const id of ["door_detailer.verdict_source", "door_detailer.counterexamples", "door_detailer.finding_replay"]) {
      const read = id === FINDING_REPLAY.id ? FINDING_REPLAY : DOOR_DETAILER_READS.find(r => r.id === id)!;
      expect(read.run(model, { elementId: "dd-door-3" })).toHaveProperty("refused");
      for (const missing of ["service_catalog", "element_type"]) {
        expect(read.run(model, { elementId: "dd-door-3" }, {
          ...WHOLE_MODEL_READ_SCOPE, holdsAll: kind => kind !== missing,
        })).toHaveProperty("refused");
      }
    }
  });

  it("refuses stale findings, clean controls, frame injection and incomplete slices", () => {
    const replay = (request: unknown) => withPackSet(PackSet.create([OPENINGS, addOnPack]), () =>
      FINDING_REPLAY.run(model, request, WHOLE_MODEL_READ_SCOPE));
    const elementId = "dd-door-3";
    const current = findings.find((f) => f.rule === RULE_IDS.egressModel && f.elementIds.includes(elementId))!;
    expect(replay({ elementId, rule: current.rule, subject: current.subject })).toMatchObject({ mark: "DD-3", property: "NoFalseForcedDoorAlarm" });
    expect(replay({ elementId, subject: "previous" })).toHaveProperty("refused");
    expect(replay({ elementId: "dd-door-2" })).toHaveProperty("refused");
    expect(replay({ elementId, frames: [] })).toHaveProperty("refused");
    expect(FINDING_REPLAY.run(model, { elementId })).toHaveProperty("refused");
  });

  it("the standard Showcase, without the add-on, has none of the doors", () => {
    const plain = createShowcaseDemoModel("dd-plain", { optIn: [OPENINGS] });
    expect(plain.elements["dd-door-1"]).toBeUndefined();
  });
});
