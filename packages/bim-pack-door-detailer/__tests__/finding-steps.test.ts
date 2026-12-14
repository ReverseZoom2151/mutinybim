/**
 * A long counterexample keeps every step and the set id within the 160-character message cap (#377 in the idea bank):
 * the same step repeated is written once with its count. The traces here are made up; no committed opening has a
 * counterexample that repeats a step yet, but a door that waits out a long timer (a delayed-egress opening, or a
 * timer near the detailing's 20-tick limit) would.
 */
import type { RuleContext } from "@permitzip/bim-pack/runtime";
import { MAX_MESSAGE, type Door } from "bim-pack-openings";
import type { ModelVerdict } from "../src/check-door";
import type { State, Violation } from "../src/explore";
import { modelMessage, whereText } from "../src/rules/finding";

const trace = (...actions: string[]): Violation<State> =>
  ({ property: "AuthorizedRelease", kind: "invariant", trace: [{ action: null, state: {} }, ...actions.map((action) => ({ action, state: {} }))] }) as unknown as Violation<State>;
const ticks = (n: number) => Array.from({ length: n }, () => "Tick");

const ctx = { name: (id: string) => id } as unknown as RuleContext;
const door = { id: "D-1", mark: "D-1" } as unknown as Door;
const verdict = { opening: "STR-1" } as unknown as ModelVerdict;

describe("counterexample steps, run-length", () => {
  it("a press, a 30-tick wait and a close: every step and the set id fit the message cap", () => {
    const v = trace("InsideOpen", ...ticks(30), "Close");
    const message = modelMessage(ctx, door, "HW-1", verdict, [v])!;
    expect(message).toBe("D-1: STR-1 model fails AuthorizedRelease (strike released without a card or inside exit) in 32 steps: inside exit, 0.5 s passes 30 times, door closes; set HW-1.");
    expect(message.length).toBeLessThanOrEqual(MAX_MESSAGE);
    expect(message.endsWith("; set HW-1.")).toBe(true);
  });

  it("collapses each run on its own, wherever it falls, and leaves single steps as they were", () => {
    expect(whereText(trace(...ticks(2), "Card", "Card", "Card", "Tick"))).toBe("in 6 steps: 0.5 s passes 2 times, card 3 times, 0.5 s passes");
    expect(whereText(trace("OutsidePress", "HonourExit"))).toBe("in 2 steps: outside plate, controller releases strike");
  });

  it("keeps the set suffix and drops the gloss before the witness when space runs out", () => {
    const v = trace("InsideOpen", ...ticks(30), "Close");
    const marked = { ...door, mark: "M".repeat(40) };
    const message = modelMessage(ctx, marked, "HW-1", verdict, [v])!;
    expect(message).toContain(whereText(v));
    expect(message.endsWith("; set HW-1.")).toBe(true);
    const long = modelMessage(ctx, marked, "HW-1", verdict, [trace(...Array<string>(50).fill("Card").flatMap(() => ["Card", "Close"])), v])!;
    expect(long).toHaveLength(MAX_MESSAGE);
    expect(long.endsWith("…; set HW-1 (+1 more).")).toBe(true);
  });

  it("counts action identities even when two labels coincide", () => {
    expect(whereText(trace("Tick", "0.5 s passes"))).toBe("in 2 steps: 0.5 s passes, 0.5 s passes");
  });

  it("uses the opening's own step words", () => {
    expect(whereText(trace("HonourExit", ...ticks(20)), "MOR-1")).toBe("in 21 steps: controller unlocks, 0.5 s passes 20 times");
  });
});
