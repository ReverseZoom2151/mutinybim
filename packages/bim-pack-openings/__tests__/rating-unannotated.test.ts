/** @jest-environment node */
/**
 * Idea 229: keep "no annotation" apart from an explicit "not rated". A door marked NR and a door with no rating
 * written are both unrated, but they lead to different actions, so the state and the finding say which. And
 * "not rated", the phrase a schedule prints, reads as unrated rather than as a rating that doesn't read.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { RULE_IDS, openingsShowcaseCommands, ratingState } from "../src";
import { saveTable } from "./fixtures/rating-table";
import { apply, door, emptyModel, level, openingsSet, saveSet, setValues, wall, withElement } from "./helpers/model";

const set = openingsSet();
const R = RULE_IDS;

function stateOf(rating: unknown): ReturnType<typeof ratingState> {
  const m = apply(set, emptyModel("openings-unannotated-state"), [level, wall("W-1", 0), door("D-1", "W-1")]);
  const d = m.elements["D-1"] as BimElement & { values?: Record<string, unknown> };
  const el = (rating === undefined ? d : { ...d, values: { ...(d.values ?? {}), "arch.fire_rating": rating } }) as BimElement;
  const model = withElement(m, el);
  return withPackSet(set, () => ratingState(model.elements, el));
}

/** One door D-1 in wall W-1, with a closer-and-latch set so only rating rules can speak. */
function oneDoor(wallValues: Record<string, unknown>, rating: string | number | null): ModelState {
  return apply(set, emptyModel("openings-unannotated-rule"), [
    level,
    wall("W-1", 0, { values: wallValues }),
    door("D-1", "W-1", { ...(rating === null ? {} : { "arch.fire_rating": rating }), "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.door_handing": "LH" }),
    saveSet("HW-1"),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
    saveTable(),
  ]);
}

const findings = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule.startsWith("openings.") && f.elementIds.includes("D-1"));

describe("ratingState keeps an explicit not-rated apart from no rating written", () => {
  it.each([
    ["NR", "NR"],
    ["non-rated", "non-rated"],
    [" n/a ", "n/a"],
    ["0 min", "0 min"],
    [0, "0"],
    ["not rated", "not rated"],
    ["Not Rated", "Not Rated"],
  ])("%j is marked not rated", (value, raw) => {
    expect(stateOf(value)).toEqual({ s: "unrated", marked: { key: "arch.fire_rating", raw } });
  });

  it.each([undefined, null, "", "   "])("%j is unannotated", (value) => {
    expect(stateOf(value)).toEqual({ s: "unrated" });
  });
});

describe("door_rating_mismatch says which kind of unrated door it is", () => {
  it("a door with no rating written", () => {
    const [f] = findings(oneDoor({ "arch.fire_resistance": 1 }, null));
    expect(f?.rule).toBe(R.doorRatingMismatch);
    expect(f?.message).toBe("D-1: no fire rating written, but wall W-1 (1-hour) needs a door rated at least 36-minute (Test-only rating table).");
  });

  it("a door marked NR", () => {
    const [f] = findings(oneDoor({ "arch.fire_resistance": 1 }, "NR"));
    expect(f?.rule).toBe(R.doorRatingMismatch);
    expect(f?.message).toBe('D-1: marked not rated ("NR"), but wall W-1 (1-hour) needs a door rated at least 36-minute (Test-only rating table).');
  });

  it('a door written "not rated" is marked not rated, and doesn\'t warn that its rating doesn\'t read', () => {
    const fs = findings(oneDoor({ "arch.fire_resistance": 1 }, "not rated"));
    expect(fs.map((f) => f.rule)).toEqual([R.doorRatingMismatch]);
    expect(fs[0]?.message).toBe('D-1: marked not rated ("not rated"), but wall W-1 (1-hour) needs a door rated at least 36-minute (Test-only rating table).');
  });

  it('a wall written "not rated" is unrated: its doors are not checked, and nothing says the wall\'s rating doesn\'t read', () => {
    expect(findings(oneDoor({ "arch.fire_resistance": "not rated" }, null))).toEqual([]);
  });
});

describe("the Showcase sheet shows both kinds of unrated door", () => {
  it("OP-2 is marked NR and OP-3 has no rating written, both in the 1-hour wall", () => {
    const base = apply(set, emptyModel("openings-unannotated-showcase"), [level]);
    const m = apply(set, base, openingsShowcaseCommands({ levelId: "L1", elements: base.elements }));
    const found = runPackLint(m, set);
    const mismatch = (id: string) => found.find((f) => f.rule === R.doorRatingMismatch && f.elementIds.includes(id))?.message ?? "";
    expect(mismatch("op-door-2").startsWith('OP-2: marked not rated ("NR"), but wall op-wall (1-hour) needs a door rated at least 36-minute')).toBe(true);
    expect(mismatch("op-door-3").startsWith("OP-3: no fire rating written, but wall op-wall (1-hour) needs a door rated at least 36-minute")).toBe(true);
  });
});
