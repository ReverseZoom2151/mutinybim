/** @jest-environment node */
import { MAX_ASSIGNMENT_CELLS, nearestFirstAssignment, solveAssignment } from "../src/math/assignment";

const X = Infinity;

/** Every way of serving targets (each by one source or none), within capacity: most served, then least cost. */
function bruteForce(cost: readonly (readonly number[])[], capacity?: readonly number[]): { assigned: number; total: number } {
  const targets = cost[0]?.length ?? 0;
  const room = cost.map((_, s) => capacity?.[s] ?? 1);
  let best = { assigned: -1, total: Infinity };
  const walk = (t: number, assigned: number, total: number) => {
    if (t === targets) {
      if (assigned > best.assigned || (assigned === best.assigned && total < best.total - 1e-9)) best = { assigned, total };
      return;
    }
    walk(t + 1, assigned, total);
    cost.forEach((row, s) => {
      const c = row[t] ?? X;
      if (c === X || (room[s] ?? 0) <= 0) return;
      room[s] = (room[s] ?? 0) - 1;
      walk(t + 1, assigned + 1, total + c);
      room[s] = (room[s] ?? 0) + 1;
    });
  };
  walk(0, 0, 0);
  return best;
}

/** A seeded generator, so the random cases are the same on every run. */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function checkValid(cost: readonly (readonly number[])[], sourceOf: readonly (number | null)[], capacity?: readonly number[]) {
  const used = cost.map(() => 0);
  sourceOf.forEach((s, t) => {
    if (s === null) return;
    expect(cost[s]?.[t]).not.toBe(X);
    used[s] = (used[s] ?? 0) + 1;
  });
  used.forEach((n, s) => expect(n).toBeLessThanOrEqual(capacity?.[s] ?? 1));
}

describe("solveAssignment", () => {
  it("finds the known optimum of a textbook square case", () => {
    const cost = [
      [4, 1, 3],
      [2, 0, 5],
      [3, 2, 2],
    ];
    const found = solveAssignment(cost);
    expect(found.total).toBe(5);
    expect(found.assigned).toBe(3);
    // Target 0 by source 1, target 1 by source 0, target 2 by source 2.
    expect(found.sourceOf).toEqual([1, 0, 2]);
  });

  it("finds a second known optimum where the diagonal is not best", () => {
    const cost = [
      [9, 2, 7, 8],
      [6, 4, 3, 7],
      [5, 8, 1, 8],
      [7, 6, 9, 4],
    ];
    const found = solveAssignment(cost);
    expect(found.total).toBe(13);
    expect(found.sourceOf).toEqual([1, 0, 2, 3]);
  });

  it("matches brute force on 300 random cases up to 7 by 7, with forbidden pairs and capacity", () => {
    const next = lcg(5289);
    for (let run = 0; run < 300; run++) {
      const sources = 1 + Math.floor(next() * 5);
      const targets = 1 + Math.floor(next() * 7);
      const cost = Array.from({ length: sources }, () => Array.from({ length: targets }, () => (next() < 0.2 ? X : Math.floor(next() * 50))));
      const capacity = run % 2 === 0 ? undefined : cost.map(() => Math.floor(next() * 3));
      const found = solveAssignment(cost, capacity ? { capacity } : undefined);
      const want = bruteForce(cost, capacity);
      checkValid(cost, found.sourceOf, capacity);
      expect({ run, assigned: found.assigned, total: found.total }).toEqual({ run, assigned: want.assigned, total: want.total });
    }
  });

  it("solves rectangular cases both ways round", () => {
    // Two sources, five targets: the two cheapest distinct pairs.
    const wide = [
      [8, 3, 9, 7, 6],
      [4, 5, 9, 2, 8],
    ];
    expect(solveAssignment(wide)).toEqual({ sourceOf: [null, 0, null, 1, null], assigned: 2, total: 5 });
    // Five sources, two targets.
    const tall = wide[0]!.map((_, t) => wide.map((row) => row[t]!));
    expect(solveAssignment(tall)).toEqual({ sourceOf: [1, 3], assigned: 2, total: 5 });
  });

  it("never makes a forbidden pair, and serves the most targets before the least cost", () => {
    // Target 1 can only be served by source 0. The cheapest pairs alone would leave it out.
    const cost = [
      [1, 10],
      [2, X],
    ];
    expect(solveAssignment(cost)).toEqual({ sourceOf: [1, 0], assigned: 2, total: 12 });
    // Nothing allowed: nothing served.
    expect(solveAssignment([[X, X], [X, X]])).toEqual({ sourceOf: [null, null], assigned: 0, total: 0 });
    // One target no source may serve, the rest solved as usual.
    expect(solveAssignment([[3, X, 1], [1, X, 3]])).toEqual({ sourceOf: [1, null, 0], assigned: 2, total: 2 });
  });

  it("treats a capacity of k as k slots of the same source, and 0 as none", () => {
    const cost = [
      [1, 1, 1],
      [5, 5, 5],
    ];
    expect(solveAssignment(cost, { capacity: [2, 1] })).toMatchObject({ assigned: 3, total: 7 });
    expect(solveAssignment(cost, { capacity: [3, 1] })).toMatchObject({ sourceOf: [0, 0, 0], total: 3 });
    expect(solveAssignment(cost, { capacity: [0, 2] })).toMatchObject({ assigned: 2, total: 10 });
    // Capacity past the number of targets is harmless.
    expect(solveAssignment(cost, { capacity: [1000, 1000] })).toMatchObject({ assigned: 3, total: 3 });
  });

  it("beats nearest-first on a crafted case", () => {
    // Sources at x = 0 and x = 3 on a line, targets at x = 2 and x = 5, distance as cost.
    const cost = [
      [2, 5],
      [1, 2],
    ];
    const greedy = nearestFirstAssignment(cost);
    expect(greedy).toEqual({ sourceOf: [1, 0], assigned: 2, total: 6 });
    expect(solveAssignment(cost)).toEqual({ sourceOf: [0, 1], assigned: 2, total: 4 });
  });

  it("gives the same answer every time, ties included", () => {
    const cost = [
      [1, 1, 1],
      [1, 1, 1],
      [1, 1, 1],
    ];
    const first = solveAssignment(cost);
    expect(first.total).toBe(3);
    for (let i = 0; i < 5; i++) expect(solveAssignment(cost)).toEqual(first);
  });

  it("handles empty input", () => {
    expect(solveAssignment([])).toEqual({ sourceOf: [], assigned: 0, total: 0 });
    expect(solveAssignment([[], []])).toEqual({ sourceOf: [], assigned: 0, total: 0 });
    expect(solveAssignment([[1, 2]], { capacity: [0] })).toEqual({ sourceOf: [null, null], assigned: 0, total: 0 });
  });

  it("refuses bad input in words", () => {
    expect(() => solveAssignment([[1, 2], [3]])).toThrow("row 1 has 1");
    expect(() => solveAssignment([[1, -1]])).toThrow("cost[0][1] is -1");
    expect(() => solveAssignment([[1, NaN]])).toThrow("cost[0][1] is NaN");
    expect(() => solveAssignment([[1, 2]], { capacity: [1.5] })).toThrow("capacity[0] is 1.5");
    expect(() => solveAssignment([[1, 2]], { capacity: [1, 1] })).toThrow("one entry per source (1)");
    const side = Math.ceil(Math.sqrt(MAX_ASSIGNMENT_CELLS)) + 1;
    const big = Array.from({ length: side }, () => new Array<number>(side).fill(1));
    expect(() => solveAssignment(big)).toThrow("Split the job");
  });

  it("refuses penalties and totals outside the finite numeric range", () => {
    expect(() => solveAssignment([[Number.MAX_VALUE, Infinity], [Infinity, Infinity]])).toThrow(/rescale/i);
    expect(() => nearestFirstAssignment([[Number.MAX_VALUE, Number.MAX_VALUE]], { capacity: [2] })).toThrow(/rescale/i);
  });

  it("solves a 200 by 200 case quickly", () => {
    const next = lcg(7);
    const cost = Array.from({ length: 200 }, () => Array.from({ length: 200 }, () => Math.floor(next() * 100_000)));
    const started = Date.now();
    const found = solveAssignment(cost);
    expect(found.assigned).toBe(200);
    expect(found.total).toBeLessThanOrEqual(nearestFirstAssignment(cost).total);
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});

describe("nearestFirstAssignment", () => {
  it("takes targets in order, each the cheapest source with room", () => {
    const cost = [
      [1, 1, 9],
      [4, 2, 3],
    ];
    expect(nearestFirstAssignment(cost, { capacity: [1, 2] })).toEqual({ sourceOf: [0, 1, 1], assigned: 3, total: 6 });
    expect(nearestFirstAssignment([[X, 1]])).toEqual({ sourceOf: [null, 0], assigned: 1, total: 1 });
  });
});
