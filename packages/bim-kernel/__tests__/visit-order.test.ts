/** @jest-environment node */
import { visitOrder, VISIT_ORDER_EXACT_MAX, VISIT_ORDER_MAX_POINTS, type VisitDistance, type VisitOrderInput, type VisitOrderPlan, type VisitPoint } from "../src/math/visit-order";

/** A seeded generator, so every run draws the same points. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
}
const scatter = (count: number, seed: number, span = 10_000): VisitPoint[] => {
  const r = lcg(seed);
  return Array.from({ length: count }, () => ({ x: Math.round(r() * span), y: Math.round(r() * span) }));
};

const ordered = (input: VisitOrderInput): VisitOrderPlan => {
  const plan = visitOrder(input);
  if (plan.status !== "ordered") throw new Error(plan.message);
  return plan;
};

const gap = (a: VisitPoint, b: VisitPoint, distance: VisitDistance) => {
  const dx = b.x - a.x, dy = b.y - a.y, dz = (b.z ?? 0) - (a.z ?? 0);
  return distance === "square" ? Math.abs(dx) + Math.abs(dy) + Math.abs(dz) : Math.hypot(dx, dy, dz);
};
function routeLength(input: VisitOrderInput, order: readonly number[]): number {
  const stops = [input.start, ...order.map((i) => input.points[i]!), ...(input.end ? [input.end] : input.loop && order.length ? [input.start] : [])];
  let total = 0;
  for (let i = 1; i < stops.length; i++) total += gap(stops[i - 1]!, stops[i]!, input.distance ?? "straight");
  return total;
}
/** Every order, to check the exact answer against. */
function bruteForce(input: VisitOrderInput): number {
  let best = Infinity;
  const walk = (left: number[], taken: number[]) => {
    if (!left.length) { best = Math.min(best, routeLength(input, taken)); return; }
    left.forEach((p, i) => walk([...left.slice(0, i), ...left.slice(i + 1)], [...taken, p]));
  };
  walk(input.points.map((_, i) => i), []);
  return best;
}

const MODES = [
  { name: "open path", extra: {} },
  { name: "open path to a fixed end", extra: { end: { x: 9_000, y: 500 } } },
  { name: "closed loop", extra: { loop: true } },
] as const;

describe("visitOrder: exact up to 12 points", () => {
  for (const mode of MODES) {
    for (const distance of ["straight", "square"] as const) {
      it(`matches brute force on small sets (${mode.name}, ${distance})`, () => {
        for (let n = 0; n <= 7; n++) {
          for (let seed = 1; seed <= 4; seed++) {
            const input: VisitOrderInput = { start: { x: 0, y: 0 }, points: scatter(n, seed * 31 + n), distance, ...mode.extra };
            const plan = ordered(input);
            expect(plan.method).toBe("exact");
            expect([...plan.order].sort((a, b) => a - b)).toEqual(input.points.map((_, i) => i));
            expect(plan.total).toBeCloseTo(bruteForce(input), 6);
            expect(plan.total).toBeCloseTo(routeLength(input, plan.order), 6);
            expect(plan.total).toBeLessThanOrEqual(plan.nearestFirstTotal + 1e-9);
          }
        }
      });
    }
  }

  it("goes round a 3 by 4 grid's perimeter and through its middle in 12 unit steps", () => {
    const grid = Array.from({ length: 12 }, (_, i) => ({ x: (i % 3) * 1_000, y: Math.floor(i / 3) * 1_000 }));
    const plan = ordered({ start: grid[0]!, points: grid.slice(1), loop: true });
    expect(plan.method).toBe("exact");
    expect(plan.total).toBeCloseTo(12_000, 9);
    expect(plan.legs).toHaveLength(12);
    for (const leg of plan.legs) expect(leg).toBeCloseTo(1_000, 9);
  });

  it("walks collinear points end to end, in either metric", () => {
    const xs = [700, 200, 1_100, 400, 900, 100, 300];
    for (const distance of ["straight", "square"] as const) {
      const plan = ordered({ start: { x: 0, y: 0 }, points: xs.map((x) => ({ x, y: 0 })), distance });
      expect(plan.order.map((i) => xs[i])).toEqual([...xs].sort((a, b) => a - b));
      expect(plan.total).toBe(1_100);
    }
  });

  it("measures square-run legs along x, y and z", () => {
    const plan = ordered({ start: { x: 0, y: 0, z: 0 }, points: [{ x: 300, y: 400, z: 1_200 }], distance: "square" });
    expect(plan.legs).toEqual([1_900]);
    expect(ordered({ start: { x: 0, y: 0, z: 0 }, points: [{ x: 300, y: 400, z: 1_200 }] }).legs).toEqual([1_300]);
  });

  it("finds the shorter order nearest-first misses", () => {
    // Nearest-first takes the close point east, then doubles back west past the start before the far point east.
    const plan = ordered({ start: { x: 0, y: 0 }, points: [{ x: 100, y: 0 }, { x: -150, y: 0 }, { x: 1_000, y: 0 }] });
    expect(plan.nearestFirstOrder).toEqual([0, 1, 2]);
    expect(plan.nearestFirstTotal).toBe(100 + 250 + 1_150);
    expect(plan.order).toEqual([1, 0, 2]);
    expect(plan.total).toBe(150 + 250 + 900);
  });
});

describe("visitOrder: above 12 points, nearest-first then 2-opt and Or-opt", () => {
  it("is never longer than nearest-first, and agrees with the exact answer on small sets", () => {
    let agreed = 0, cases = 0;
    for (const mode of MODES) {
      for (const distance of ["straight", "square"] as const) {
        for (let seed = 1; seed <= 20; seed++) {
          const input: VisitOrderInput = { start: { x: 5_000, y: 5_000 }, points: scatter(9, seed * 7), distance, ...mode.extra };
          const exact = ordered(input);
          const improved = ordered({ ...input, method: "improved" });
          expect(improved.method).toBe("improved");
          expect(improved.total).toBeLessThanOrEqual(improved.nearestFirstTotal + 1e-9);
          expect(improved.total).toBeGreaterThanOrEqual(exact.total - 1e-6);
          cases++;
          if (Math.abs(improved.total - exact.total) < 1e-6) agreed++;
        }
      }
    }
    // A local optimum is not a proof, but on these 120 sets of nine it finds the exact length every time.
    expect(agreed).toBe(cases);
  });

  it("is never longer than nearest-first on larger sets, in every mode and metric", () => {
    for (const mode of MODES) {
      for (const distance of ["straight", "square"] as const) {
        for (const n of [13, 40, 120]) {
          const input: VisitOrderInput = { start: { x: 0, y: 0 }, points: scatter(n, n + 3), distance, ...mode.extra };
          const plan = ordered(input);
          expect(plan.method).toBe("improved");
          expect([...plan.order].sort((a, b) => a - b)).toEqual(input.points.map((_, i) => i));
          expect(plan.total).toBeCloseTo(routeLength(input, plan.order), 6);
          expect(plan.total).toBeLessThanOrEqual(plan.nearestFirstTotal + 1e-9);
        }
      }
    }
  });

  it("straightens 30 shuffled collinear points into one pass", () => {
    const r = lcg(99);
    const xs = Array.from({ length: 30 }, (_, i) => (i + 1) * 100).sort(() => r() - 0.5);
    const plan = ordered({ start: { x: 0, y: 0 }, points: xs.map((x) => ({ x, y: 0 })) });
    expect(plan.method).toBe("improved");
    expect(plan.order.map((i) => xs[i])).toEqual([...xs].sort((a, b) => a - b));
    expect(plan.total).toBe(3_000);
  });

  it("goes round a 6 by 6 grid in its 36 unit steps", () => {
    const grid = Array.from({ length: 36 }, (_, i) => ({ x: (i % 6) * 1_000, y: Math.floor(i / 6) * 1_000 }));
    const plan = ordered({ start: grid[0]!, points: grid.slice(1), loop: true });
    expect(plan.method).toBe("improved");
    // 36 unit steps is the shortest loop. Without the kicks the local search kept a diagonal (36.8); nearest-first makes 40.
    expect(plan.total).toBeCloseTo(36_000, 6);
    expect(plan.nearestFirstTotal).toBeCloseTo(40_000, 6);
  });

  it(`orders ${VISIT_ORDER_MAX_POINTS} points quickly`, () => {
    const input: VisitOrderInput = { start: { x: 0, y: 0 }, points: scatter(VISIT_ORDER_MAX_POINTS, 5, 100_000) };
    const began = performance.now();
    const plan = ordered(input);
    const took = performance.now() - began;
    expect(plan.total).toBeLessThan(plan.nearestFirstTotal);
    // Measured near 0.7 s on a busy machine; the bound leaves room for a slow CI runner.
    expect(took).toBeLessThan(5_000);
  });
});

describe("visitOrder: the same input gives the same order", () => {
  it("repeats itself exactly, exact and improved", () => {
    for (const n of [8, 60]) {
      const input: VisitOrderInput = { start: { x: 0, y: 0 }, points: scatter(n, 17), loop: true, distance: "square" };
      expect(ordered(input)).toEqual(ordered({ ...input, points: input.points.map((p) => ({ ...p })) }));
    }
  });

  it("keeps ties in index order", () => {
    // Four corners of a square from its centre: the loop is as long either way round, so it reaches the lower index first.
    const corners = [{ x: 1, y: 1 }, { x: -1, y: 1 }, { x: -1, y: -1 }, { x: 1, y: -1 }];
    const plan = ordered({ start: { x: 0, y: 0 }, points: corners, loop: true });
    expect(plan.order).toEqual([0, 1, 2, 3]);
    // Points in the same place come in index order.
    const same = ordered({ start: { x: 0, y: 0 }, points: [{ x: 5, y: 5 }, { x: 5, y: 5 }, { x: 5, y: 5 }] });
    expect(same.order).toEqual([0, 1, 2]);
    expect(same.legs).toEqual([Math.hypot(5, 5), 0, 0]);
  });
});

describe("visitOrder: legs and edge cases", () => {
  it("has one leg per stop, and a last leg to the end or back to the start", () => {
    const points = scatter(5, 3);
    expect(ordered({ start: { x: 0, y: 0 }, points }).legs).toHaveLength(5);
    expect(ordered({ start: { x: 0, y: 0 }, points, loop: true }).legs).toHaveLength(6);
    expect(ordered({ start: { x: 0, y: 0 }, points, end: { x: 1, y: 1 } }).legs).toHaveLength(6);
  });

  it("with nothing to visit, goes nowhere, or straight to a fixed end", () => {
    expect(ordered({ start: { x: 0, y: 0 }, points: [] })).toMatchObject({ order: [], legs: [], total: 0, nearestFirstTotal: 0 });
    expect(ordered({ start: { x: 0, y: 0 }, points: [], loop: true })).toMatchObject({ order: [], legs: [], total: 0 });
    expect(ordered({ start: { x: 0, y: 0 }, points: [], end: { x: 3, y: 4 } })).toMatchObject({ order: [], legs: [5], total: 5 });
  });

  it("uses Held–Karp up to 12 points and the local search from 13", () => {
    expect(ordered({ start: { x: 0, y: 0 }, points: scatter(VISIT_ORDER_EXACT_MAX, 1) }).method).toBe("exact");
    expect(ordered({ start: { x: 0, y: 0 }, points: scatter(VISIT_ORDER_EXACT_MAX + 1, 1) }).method).toBe("improved");
  });
});

describe("visitOrder: refusals", () => {
  const start = { x: 0, y: 0 };
  it(`refuses more than ${VISIT_ORDER_MAX_POINTS} points by name`, () => {
    expect(visitOrder({ start, points: scatter(VISIT_ORDER_MAX_POINTS + 1, 2) })).toMatchObject({ status: "refused", reason: "too_many_points" });
  });
  it("refuses a loop with a fixed end, a bad point, or an unknown distance or method", () => {
    expect(visitOrder({ start, points: [], loop: true, end: { x: 1, y: 1 } })).toMatchObject({ status: "refused", reason: "end_with_loop" });
    expect(visitOrder({ start, points: [{ x: Number.NaN, y: 0 }] })).toMatchObject({ status: "refused", reason: "bad_point", message: expect.stringContaining("points[0]") });
    expect(visitOrder({ start: { x: 0, y: Infinity }, points: [] })).toMatchObject({ status: "refused", reason: "bad_point" });
    expect(visitOrder({ start, points: [{ x: 1, y: 1, z: Number.NaN }] })).toMatchObject({ status: "refused", reason: "bad_point" });
    expect(visitOrder({ start, points: [], distance: "manhattan" as VisitDistance })).toMatchObject({ status: "refused", reason: "bad_distance" });
    expect(visitOrder({ start, points: [], method: "brute" as "auto" })).toMatchObject({ status: "refused", reason: "bad_method" });
  });
});
