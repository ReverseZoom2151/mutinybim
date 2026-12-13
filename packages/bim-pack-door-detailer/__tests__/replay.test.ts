/**
 * @jest-environment node
 *
 * A finding's counterexample is meant to play on the model's door one frame at a time, and every frame must be a
 * state the checker reached (#305 in the idea bank). replayTrace is that player's core: it walks a stored trace along
 * a committed canonical graph and refuses any step that is not an edge of the graph. These tests replay STR-1's
 * counterexamples exactly as TLC stored them in its receipt, on the graphs TLC dumped, and then tamper with a step.
 */
import { readFileSync } from "node:fs";
import { replayTrace, type CanonicalGraph, type State } from "../src";
import { graphFile, loadCases, loadReceipt, STR1_DIR } from "./helpers/formal";

const receipt = loadReceipt(STR1_DIR)!;
const graphOf = (short: string) => JSON.parse(readFileSync(graphFile(short), "utf8")) as CanonicalGraph;
const traceOf = (short: string) => receipt.cases.find((c) => c.id === short)!.trace;
const FAULTS = loadCases().filter((c) => c.expected.kind !== "pass").map((c) => [c.short, c.expected.witnessStates!] as const);

describe("replaying a stored STR-1 counterexample through its canonical graph", () => {
  it.each(FAULTS)("%s: every frame of TLC's trace is the graph's initial state or a successor along a labelled edge", (short, witness) => {
    const g = graphOf(short);
    const trace = traceOf(short);
    const frames = replayTrace(g, trace);
    // Each fault case has a stored trace of TLC's witness length; a missing one would replay nothing.
    expect(frames).toHaveLength(witness);
    expect(frames[0]!.index).toBe(g.initial);
    // Each frame decodes back to the state TLC stored, and its action is TLC's.
    expect(frames.map((f) => [f.action, f.state])).toEqual(trace.map((s) => [s.action, s.state]));
  });

  it("outside-to-rex replays as outside plate, then the controller releasing the strike", () => {
    expect(replayTrace(graphOf("outside-to-rex"), traceOf("outside-to-rex")).map((f) => f.action)).toEqual([null, "OutsidePress", "HonourExit"]);
  });

  describe("refuses a step the graph doesn't take", () => {
    const g = graphOf("outside-to-rex");
    const [s0, s1, s2] = traceOf("outside-to-rex") as readonly { action: string | null; state: State }[];

    it("a jump to a reached state that isn't a successor (the plate press skipped)", () => {
      expect(() => replayTrace(g, [s0!, s2!])).toThrow(/step 1 \(HonourExit\) goes to state \d+, which is not a successor of state \d+/);
    });

    it("a real successor under the wrong action", () => {
      expect(() => replayTrace(g, [s0!, { ...s1!, action: "Card" }])).toThrow(/step 1 \(Card\) .* not a successor/);
    });

    it("a state the graph never reached, an unknown action, and a trace that doesn't start at the initial state", () => {
      expect(() => replayTrace(g, [s0!, { action: "OutsidePress", state: { ...s1!.state, strikeLeft: 99 } }])).toThrow(/step 1 is a state the graph never reached/);
      expect(() => replayTrace(g, [s0!, { ...s1!, action: "Teleport" }])).toThrow(/step 1 names no action of the graph/);
      expect(() => replayTrace(g, [s1!])).toThrow(/step 0 is reached by OutsidePress/);
      expect(() => replayTrace(g, [{ action: null, state: s2!.state }])).toThrow(/step 0 is not the graph's initial state/);
    });

    it("a trace from another opening's variables", () => {
      expect(() => replayTrace(g, [{ action: null, state: { ...s0!.state, eptOpen: false } }])).toThrow(/other variables than the graph/);
    });
  });
});
