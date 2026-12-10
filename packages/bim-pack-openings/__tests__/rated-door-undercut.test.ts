/**
 * @jest-environment node
 *
 * Mike's idea #325, first step: a door field for the bottom undercut, and a rule that a fire-rated door with no
 * undercut says it isn't checked. Before this, no door stored an undercut and nothing said the gap went unchecked.
 */
import { packFieldRegistry, runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { GAP_RULE_IDS, RATED_DOOR_PARAMETER_SET, UNDERCUT_KEY, undercutOf } from "../src";
import { apply, door, emptyModel, level, openingsSet, setValues, wall } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("openings-undercut"), [
  level,
  wall("W-1", 0),
  wall("W-2", 1),
  wall("W-3", 2),
  door("D-RATED", "W-1", { "arch.fire_rating": "60 min" }),
  door("D-SET", "W-2", { "arch.fire_rating": "45 min", [UNDERCUT_KEY]: 19 }),
  door("D-PLAIN", "W-3"),
]);
const undercut = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule === GAP_RULE_IDS.undercutNotChecked);

describe("the bottom undercut field", () => {
  it("registers Bottom undercut (Openings) on arch.door as a length in millimetres", () => {
    expect(RATED_DOOR_PARAMETER_SET.parameters.map((p) => p.key)).toEqual([UNDERCUT_KEY]);
    const f = withPackSet(set, () => packFieldRegistry(set).field("arch.door", UNDERCUT_KEY));
    expect(f?.label).toBe("Bottom undercut (Openings)");
    expect(f?.valueType).toBe("quantity");
  });

  it("reads a length of 0 or more; anything else doesn't read", () => {
    const d = (v: unknown) => ({ kind: "opening", values: { [UNDERCUT_KEY]: v } }) as never;
    expect(undercutOf(d(19))).toEqual({ s: "ok", mm: 19 });
    expect(undercutOf(d(0))).toEqual({ s: "ok", mm: 0 });
    expect(undercutOf(d(undefined))).toEqual({ s: "unset" });
    expect(undercutOf(d(-3))).toEqual({ s: "bad", raw: "-3" });
  });
});

describe("openings.undercut_not_checked", () => {
  it("a rated door with no undercut is not checked; a rated door with one, and an unrated door, say nothing", () => {
    const found = undercut(base);
    expect(found.map((f) => [f.severity, f.elementIds])).toEqual([["info", ["D-RATED"]]]);
    expect(found[0]?.message).toMatch(/bottom undercut not checked on a 1-hour rated door; it stores none; fill Bottom undercut \(Openings\)/);
  });

  it("filling the undercut clears it", () => {
    expect(undercut(apply(set, base, [setValues(["D-RATED"], { [UNDERCUT_KEY]: 13 })]))).toEqual([]);
  });

  it("waits until a door in the model stores an undercut, so older models get no new finding", () => {
    const none = apply(set, emptyModel("openings-undercut-none"), [level, wall("W-1", 0), door("D-RATED", "W-1", { "arch.fire_rating": "60 min" })]);
    expect(undercut(none)).toEqual([]);
  });
});
