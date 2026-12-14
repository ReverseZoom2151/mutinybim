/**
 * @jest-environment node
 *
 * DLY-1, delayed egress, as timed duties: the port on single steps, then the opening through the rules on a made-up
 * door (D-1 in a made-up wall, hardware set HW-1: a fail-safe electrified lock that holds the egress side).
 *
 * The approved delay is a project requirement the user enters (approvedEgressDelaySeconds), kept apart from the
 * controller's own setting (egressDelayTicks). Neither has a default and neither is a code value here, so a project
 * with an approved 30 s delay passes with a 30 s setting, and a missing value is reported as not checked, never
 * passed. Synthetic generic openings only; nothing here describes a real door, product or approval.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { checkDoor, DLY1_DESIGN, dly1Spec, explore, RULE_IDS, type Dly1State, type Spec } from "../src";
import { apply, detailerSet, door, emptyModel, level, refusal, saveDetailing, saveSet, setValues, wall } from "./helpers/model";

const run = (spec: Spec<Dly1State>, names: readonly string[]): Dly1State => {
  let s = spec.init[0]!;
  for (const name of names) {
    const next = spec.actions.find((a) => a.name === name)!.next(s);
    if (next.length !== 1) throw new Error(`${name} gives ${next.length} successors`);
    s = next[0]!;
  }
  return s;
};
const isEnabled = (spec: Spec<Dly1State>, s: Dly1State, name: string) => spec.actions.find((a) => a.name === name)!.next(s).length > 0;
const ticks = (n: number) => Array.from({ length: n }, () => "Tick");

describe("DLY-1 port: the delay as a timed duty", () => {
  const spec = dly1Spec({ NuisanceTicks: 0, ApprovedNuisanceTicks: 4, DelayTicks: 4, ApprovedTicks: 6, ResetOnRelease: false });

  it("a push starts the delay and the alarm; letting go doesn't stop it; the lock releases when it runs out", () => {
    expect(run(spec, ["Push"])).toMatchObject({ committed: true, delayLeft: 4, alarm: true, released: false });
    expect(run(spec, ["Push", "LetGo", "Tick"])).toMatchObject({ pushing: false, committed: true, delayLeft: 3, alarm: true });
    expect(run(spec, ["Push", "LetGo", ...ticks(3)]).released).toBe(false);
    expect(run(spec, ["Push", "LetGo", ...ticks(4)])).toMatchObject({ released: true, delayLeft: 0, alarm: true });
  });

  it("the door opens only once released, and stays released and alarmed until a manual reset with the door shut", () => {
    const pushed = run(spec, ["Push", "LetGo"]);
    expect(isEnabled(spec, pushed, "Open")).toBe(false);
    const opened = run(spec, ["Push", "LetGo", ...ticks(4), "Open"]);
    expect(isEnabled(spec, opened, "Reset")).toBe(false);
    expect(run(spec, ["Push", "LetGo", ...ticks(4), "Open", "Close", "Reset"])).toEqual(spec.init[0]);
  });

  it("loss of power releases the lock, and it stays released when power returns, until a manual reset", () => {
    const back = run(spec, ["PowerLoss", "PowerReturn"]);
    expect(back).toMatchObject({ power: true, released: true });
    expect(run(spec, ["PowerLoss", "PowerReturn", "Reset"])).toEqual(spec.init[0]);
  });

  it("with the initiating contact also resetting, letting go cancels a running delay and its alarm", () => {
    const faulty = dly1Spec({ NuisanceTicks: 0, ApprovedNuisanceTicks: 4, DelayTicks: 4, ApprovedTicks: 6, ResetOnRelease: true });
    expect(run(faulty, ["Push", "Tick", "LetGo"])).toEqual(faulty.init[0]);
  });

  it("the approved delay is a check, not a timer: the graph is the same for any approval, only the verdict changes", () => {
    const at = (approved: number) => explore(dly1Spec({ NuisanceTicks: 0, ApprovedNuisanceTicks: 4, DelayTicks: 60, ApprovedTicks: approved, ResetOnRelease: false }));
    const [ok, short] = [at(60), at(30)];
    expect([ok.distinct, ok.violations]).toEqual([145, []]);
    expect([short.distinct, short.violations.map((v) => [v.property, v.trace.length])]).toEqual([145, [["ReleaseByDeadline", 32]]]);
  });
});

const set = detailerSet();
const OURS = new Set<string>(Object.values(RULE_IDS));
const E = RULE_IDS.egressModel;
const N = RULE_IDS.modelNotChecked;
type Fields = Record<string, unknown>;

/** DLY-1 as designed: a fail-safe lock holding the egress side, a 15 s controller delay, approved 15 s. */
const DESIGN_SET = { electrifiedLock: "fail_safe", egressSide: "held_when_locked" } as const;
const DESIGN_DETAILING: Fields = { opening: "DLY-1", exitSwitchInput: "exit_request_input", egressDelayTicks: 30, approvedEgressDelaySeconds: 15, nuisanceTicks: 0, approvedNuisanceTicks: 4 };

function model(detailing: Fields = {}, hardware: Record<string, string | undefined> = {}, drop: readonly string[] = []): ModelState {
  const d: Fields = { ...DESIGN_DETAILING, ...detailing };
  for (const k of drop) delete d[k];
  return apply(set, emptyModel("door-detailer-dly1"), [
    level,
    wall("W-1", 0),
    door("D-1", "W-1"),
    saveSet("HW-1", { ...DESIGN_SET, ...hardware }),
    saveDetailing("HW-1", d),
    setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
  ]);
}
const ours = (m: ModelState) => runPackLint(m, set).filter((f) => OURS.has(f.rule));
const findings = (m: ModelState) => ours(m).map((f) => [f.rule, f.message]);
const notChecked = (reason: string) => [[N, `D-1: modelled opening not checked: ${reason} (set HW-1).`]];
const checked = (m: ModelState) => withPackSet(set, () => checkDoor(m.elements, m.elements["D-1"]!));

describe("DLY-1 through the rules: the approved delay is the project's, not a fixed 15 s", () => {
  it("as designed (15 s set, 15 s approved) the door is checked and clean, with design.cfg's constants", () => {
    const m = model();
    const c = checked(m);
    expect(c.s === "checked" && [c.verdict.constants, c.verdict.violations]).toEqual([DLY1_DESIGN, []]);
    expect(ours(m)).toEqual([]);
  });

  it("a 30 s setting against a 30 s approval passes (TLC's approved-30 case)", () => {
    const m = model({ egressDelayTicks: 60, approvedEgressDelaySeconds: 30 });
    const c = checked(m);
    expect(c.s === "checked" && [c.verdict.constants, c.verdict.distinct, c.verdict.violations]).toEqual([{ NuisanceTicks: 0, ApprovedNuisanceTicks: 4, DelayTicks: 60, ApprovedTicks: 60, ResetOnRelease: false }, 145, []]);
    expect(ours(m)).toEqual([]);
  });

  it("a 30 s setting against a 15 s approval is an error naming the deadline and its steps (TLC's delay-over-approval case)", () => {
    const out = ours(model({ egressDelayTicks: 60 }));
    expect(out.map((f) => [f.rule, f.severity, f.message])).toEqual([
      [E, "error", "D-1: DLY-1 model fails ReleaseByDeadline (door still locked when the approved delay runs out) in 31 steps: exit device pushed, 0.5 s passes 30 times; set HW-1."],
    ]);
  });

  it("takes a qualifying press, then counts the delay from commitment", () => {
    const timed = dly1Spec({ ...DLY1_DESIGN, NuisanceTicks: 4 });
    expect(run(timed, ["Push", ...ticks(3), "LetGo"])).toMatchObject({ committed: false, delayLeft: 0, alarm: false });
    expect(run(timed, ["Push", ...ticks(4), "LetGo"])).toMatchObject({ committed: true, delayLeft: 30, alarm: true });
    expect(run(timed, ["Push", ...ticks(33)])).toMatchObject({ released: false });
    expect(run(timed, ["Push", ...ticks(34)])).toMatchObject({ released: true });
    expect(ours(model({ nuisanceTicks: 4 }))).toEqual([]);
    expect(ours(model({ nuisanceTicks: 5 }))[0]?.message).toContain("NuisanceBound");
    expect(ours(model({ nuisanceTicks: 5, approvedNuisanceTicks: 5 }))).toEqual([]);
    for (const field of ["nuisanceTicks", "approvedNuisanceTicks"]) {
      expect(checked(model({}, {}, [field]))).toMatchObject({ s: "not_checked", reason: expect.stringContaining(field) });
    }
  });

  it("a shorter setting than the approval passes", () => {
    expect(ours(model({ egressDelayTicks: 20, approvedEgressDelaySeconds: 30 }))).toEqual([]);
  });

  it.each([
    ["no approved delay", [], ["approvedEgressDelaySeconds"], "the detailing gives no approvedEgressDelaySeconds: enter the delay the authority approved for this door"],
    ["no controller delay", [], ["egressDelayTicks"], "the detailing gives no egressDelayTicks: enter the controller's egress delay setting"],
  ] as const)("%s is not checked, never passed", (_, _extra, drop, reason) => {
    expect(findings(model({}, {}, drop))).toEqual(notChecked(reason));
  });

  it.each([
    ["a fail-secure lock", {}, { electrifiedLock: "fail_secure" }, "DLY-1 models a delayed-egress lock that releases on loss of power; the set's lock is fail-secure"],
    ["a free egress side", {}, { egressSide: "free" }, "a delayed-egress lock holds the egress side; the set says its egress side is free"],
    ["the contact on another input", { exitSwitchInput: "other_input" }, {}, "DLY-1 models the exit device's initiating contact on the controller's exit-request input only"],
    ["an outside plate", { outsidePlate: "exit_request_input" }, {}, "DLY-1 has no outside plate"],
    ["a field for another opening", { strikeTimeTicks: 4 }, {}, "the detailing's strikeTimeTicks doesn't apply to DLY-1"],
  ] as const)("%s is not checked", (_, detailing, hardware, reason) => {
    expect(findings(model(detailing, hardware))).toEqual(notChecked(reason));
  });

  it("the other openings refuse DLY-1's fields, so a field is never silently ignored", () => {
    const m = apply(set, emptyModel("door-detailer-dly1-str"), [
      level,
      wall("W-1", 0),
      door("D-1", "W-1"),
      saveSet("HW-1", {}),
      saveDetailing("HW-1", { approvedEgressDelaySeconds: 30 }),
      setValues(["D-1"], { "openings.hardware_set": "HW-1" }),
    ]);
    expect(findings(m)).toEqual(notChecked("the detailing's approvedEgressDelaySeconds doesn't apply to STR-1"));
  });

  it("the record refuses delays outside what this version checks", () => {
    const m = model();
    for (const bad of [{ approvedEgressDelaySeconds: 0 }, { approvedEgressDelaySeconds: 60 }, { approvedEgressDelaySeconds: 20 }, { nuisanceTicks: -1 }, { approvedNuisanceTicks: 1.5 }, { approvedEgressDelaySeconds: 15.5 }, { egressDelayTicks: 0 }, { egressDelayTicks: 121 }]) {
      expect([bad, refusal(set, m, saveDetailing("HW-2", { ...DESIGN_DETAILING, ...bad }))]).not.toEqual([bad, null]);
    }
    expect(refusal(set, m, saveDetailing("HW-2", { ...DESIGN_DETAILING, egressDelayTicks: 120, approvedEgressDelaySeconds: 30 }))).toBeNull();
  });
});
