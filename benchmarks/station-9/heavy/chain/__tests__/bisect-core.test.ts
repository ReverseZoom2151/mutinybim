/** @jest-environment node */
// Idea 314: the search behind bisect.mts, on made-up commit lines (no chain is rebuilt here).
import { bisectChain, countChanges, type ChainCounts } from "../bisect-core.mts";

const GOOD: ChainCounts = { elements: 6417, unexplained: 0 };
const commits = Array.from({ length: 40 }, (_, i) => `c${String(i).padStart(2, "0")}`);
/** A probe whose counts are GOOD before `firstBad`, then `after`; it records what it rebuilt. */
const line = (firstBad: number, after: ChainCounts, later?: { at: number; counts: ChainCounts }) => {
  const calls: string[] = [];
  const probe = async (c: string) => {
    calls.push(c);
    const i = commits.indexOf(c);
    if (later && i >= later.at) return later.counts;
    return i >= firstBad ? after : GOOD;
  };
  return { probe, calls };
};

describe("Station 9 chain bisect (idea 314)", () => {
  it("names the first commit whose element or unexplained count changes", async () => {
    for (const firstBad of [1, 2, 17, 38, 39]) {
      const { probe } = line(firstBad, { elements: 6412, unexplained: 20 });
      const r = await bisectChain(commits, probe);
      expect([firstBad, r.first, r.before]).toStrictEqual([firstBad, commits[firstBad], commits[firstBad - 1]]);
      expect(r.firstCounts).toStrictEqual({ elements: 6412, unexplained: 20 });
    }
  });

  it("an unexplained count that moves with the element count held still is a change too", async () => {
    const { probe } = line(9, { elements: 6417, unexplained: 2 });
    expect((await bisectChain(commits, probe)).first).toBe("c09");
  });

  it("rebuilds no more commits than a binary search needs, and never one twice", async () => {
    const { probe, calls } = line(23, { elements: 6412, unexplained: 20 });
    await bisectChain(commits, probe);
    expect(calls.length).toBeLessThanOrEqual(2 + Math.ceil(Math.log2(commits.length)));
    expect(new Set(calls).size).toBe(calls.length);
  });

  it("says nothing moved when the bad commit's counts match the good commit's, after two rebuilds", async () => {
    const { probe, calls } = line(99, GOOD);
    const r = await bisectChain(commits, probe);
    expect([r.first, calls]).toStrictEqual([null, ["c00", "c39"]]);
  });

  it("with two changes in the range, the commit it names is a real change: its counts differ and the one before matches", async () => {
    // Mike's case: one commit loses 5 elements and leaves 20 unexplained, a later one adds 2 more unexplained.
    const { probe } = line(12, { elements: 6412, unexplained: 20 }, { at: 30, counts: { elements: 6412, unexplained: 22 } });
    const r = await bisectChain(commits, probe);
    expect(r.first).toBe("c12");
    expect(countChanges(r.firstCounts!, r.bad)).toStrictEqual(["unexplained 20 -> 22 (+2)"]);
  });

  it("prints each moved count with its difference", () => {
    expect(countChanges(GOOD, { elements: 6412, unexplained: 20 })).toStrictEqual(["elements 6,417 -> 6,412 (-5)", "unexplained 0 -> 20 (+20)"]);
    expect(countChanges(GOOD, GOOD)).toStrictEqual([]);
  });

  it("refuses a range without a good and a bad commit", async () => {
    await expect(bisectChain(["c00"], async () => GOOD)).rejects.toThrow("a good commit and a later bad commit");
  });
});
