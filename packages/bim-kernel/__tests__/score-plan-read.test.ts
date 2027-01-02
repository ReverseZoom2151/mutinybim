/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * #5286 slice 1: score a plan read against an answer key. Hand-built reads and keys: perfect, shifted,
 * missing, extra, reversed, openings on the wrong host, the alignment offset reported, the solver against
 * brute force, and malformed keys refused naming the field.
 */
import { readRegisteredPlan, scorePlanRead, solveAssignment, type PlanScoreInput, type UnderlayVectorData } from "../src";

const wall = (id: string, x1: number, y1: number, x2: number, y2: number) => ({ id, start: { x: x1, y: y1 }, end: { x: x2, y: y2 } });

// A 6 m by 4 m room split by one wall at x = 3000, with a door in the split wall and a window in the south wall.
const KEY: PlanScoreInput = {
  walls: [
    wall("S", 0, 0, 6000, 0), wall("E", 6000, 0, 6000, 4000), wall("N", 6000, 4000, 0, 4000),
    wall("W", 0, 4000, 0, 0), wall("M", 3000, 0, 3000, 4000),
  ],
  doors: [{ id: "D-1", hinge: { x: 3000, y: 1500 }, strike: { x: 3000, y: 2400 }, wallIndex: 4 }],
  windows: [{ id: "WIN-1", center: { x: 1500, y: 0 }, wallIndex: 0 }],
};

const shifted = (input: PlanScoreInput, dx: number, dy: number): PlanScoreInput => {
  const m = (p: { x: number; y: number }) => ({ x: p.x + dx, y: p.y + dy });
  return {
    walls: input.walls.map((w) => ({ ...w, start: m(w.start), end: m(w.end) })),
    doors: (input.doors ?? []).map((d) => ({ ...d, hinge: m(d.hinge), strike: m(d.strike) })),
    windows: (input.windows ?? []).map((w) => ({ ...w, center: m(w.center) })),
  };
};

describe("scorePlanRead", () => {
  it("scores a read identical to its key 1.0 with no error", () => {
    const s = scorePlanRead(KEY, KEY);
    for (const cls of [s.walls, s.doors, s.windows]) expect([cls.precision, cls.recall, cls.f1]).toEqual([1, 1, 1]);
    expect(s.walls.meanEndpointErrorMm).toBe(0);
    expect(s.walls.maxEndpointErrorMm).toBe(0);
    expect(s.walls.overlapRatio).toBe(1);
    expect(s.walls.missing).toEqual([]);
    expect(s.walls.extra).toEqual([]);
    expect(s.alignment).toEqual({ method: "none", offsetMm: { x: 0, y: 0 } });
    expect(s.doors.matches).toEqual([{ readId: "D-1", keyId: "D-1", positionErrorMm: 0, hostChecked: true }]);
  });

  it("matches a wall drawn the other way round", () => {
    const read = { walls: [wall("R", 6000, 0, 0, 0)] };
    const s = scorePlanRead(read, { walls: [KEY.walls[0]!] });
    expect(s.walls.matched).toBe(1);
    expect(s.walls.matches[0]).toMatchObject({ readId: "R", keyId: "S", endpointErrorMm: 0, angleDeg: 0, overlap: 1 });
  });

  it("reports one missing wall as recall (n-1)/n, precision 1", () => {
    const read = { walls: KEY.walls.filter((w) => w.id !== "N") };
    const s = scorePlanRead(read, KEY);
    expect(s.walls).toMatchObject({ keyCount: 5, readCount: 4, matched: 4, precision: 1, recall: 0.8, f1: 0.8889, missing: ["N"], extra: [] });
    // Shared length over combined length: the 4 matched walls share 18 m of the key's 24 m and the read's 18 m.
    expect(s.walls.overlapRatio).toBe(0.75);
  });

  it("reports an extra wall as precision n/(n+1), recall 1", () => {
    const read = { walls: [...KEY.walls, wall("X", 0, 2000, 3000, 2000)] };
    const s = scorePlanRead(read, KEY);
    expect(s.walls).toMatchObject({ matched: 5, precision: 0.8333, recall: 1, extra: ["X"], missing: [] });
  });

  it("matches a read shifted under the tolerance, and reports the error in mm", () => {
    const s = scorePlanRead(shifted(KEY, 0, 40), KEY);
    expect(s.walls.matched).toBe(5);
    expect(s.walls.maxEndpointErrorMm).toBe(40);
    expect(s.doors.matches[0]!.positionErrorMm).toBe(40);
    expect(s.windows.matches[0]!.positionErrorMm).toBe(40);
  });

  it("refuses a read shifted over the tolerance, and finds it again only with an alignment it reports", () => {
    const moved = shifted(KEY, 400, -250);
    const plain = scorePlanRead(moved, KEY);
    expect(plain.walls.matched).toBeLessThan(5);
    expect(plain.doors.matched).toBe(0);
    const aligned = scorePlanRead(moved, KEY, { align: "centroid" });
    expect(aligned.alignment).toEqual({ method: "centroid", offsetMm: { x: -400, y: 250 } });
    expect([aligned.walls.f1, aligned.doors.f1, aligned.windows.f1]).toEqual([1, 1, 1]);
    const given = scorePlanRead(moved, KEY, { align: { x: -400, y: 250 } });
    expect(given.alignment.method).toBe("given");
    expect(given.walls.meanEndpointErrorMm).toBe(0);
  });

  it("gates walls on angle, centreline distance and overlap", () => {
    const key = { walls: [wall("K", 0, 0, 4000, 0)] };
    expect(scorePlanRead({ walls: [wall("turned", 0, 0, 4000, 700)] }, key).walls.matched).toBe(0);
    expect(scorePlanRead({ walls: [wall("far", 0, 200, 4000, 200)] }, key).walls.matched).toBe(0);
    expect(scorePlanRead({ walls: [wall("short", 0, 0, 1000, 0)] }, key).walls.matched).toBe(0);
    expect(scorePlanRead({ walls: [wall("short", 0, 0, 1000, 0)] }, key, { minOverlap: 0.2 }).walls.matched).toBe(1);
    expect(scorePlanRead({ walls: [wall("far", 0, 200, 4000, 200)] }, key, { wallToleranceMm: 250 }).walls.matches[0]!.offsetMm).toBe(200);
  });

  it("does not match a door hosted on a wall that matched another key wall", () => {
    // The read puts the door on the south wall (index 0); the key has it on the middle wall.
    const read = { ...KEY, doors: [{ id: "D-1", hinge: { x: 3000, y: 1500 }, strike: { x: 3000, y: 2400 }, wallIndex: 0 }] };
    const s = scorePlanRead(read, KEY);
    expect(s.doors).toMatchObject({ matched: 0, missing: ["D-1"], extra: ["D-1"] });
    // A key door without a host is matched on position alone, and says so.
    const keyNoHost = { ...KEY, doors: [{ hinge: { x: 3000, y: 1500 }, strike: { x: 3000, y: 2400 } }] };
    expect(scorePlanRead(read, keyNoHost).doors.matches).toEqual([{ readId: "D-1", keyId: "D1", positionErrorMm: 0, hostChecked: false }]);
  });

  it("keeps as many pairs as the gates allow before the least cost", () => {
    // Read A sits between key 1 and key 2; read B only fits key 2. Greedy-by-cost would pair A with 2 and leave B out.
    const key = { walls: [wall("K1", 0, 0, 4000, 0), wall("K2", 0, 120, 4000, 120)] };
    const read = { walls: [wall("A", 0, 70, 4000, 70), wall("B", 0, 240, 4000, 240)] };
    const s = scorePlanRead(read, key);
    expect(s.walls.matched).toBe(2);
    expect(s.walls.matches.map((m) => [m.readId, m.keyId])).toEqual([["A", "K1"], ["B", "K2"]]);
  });

  it("gives the same pairs every time for the same inputs, with ties to list order", () => {
    const key = { walls: [wall("K1", 0, 0, 4000, 0), wall("K2", 0, 0, 4000, 0)] };
    const read = { walls: [wall("A", 0, 0, 4000, 0), wall("B", 0, 0, 4000, 0)] };
    const first = scorePlanRead(read, key);
    expect(scorePlanRead(read, key)).toEqual(first);
    expect(first.walls.matched).toBe(2);
  });

  it("reports null ratios when a class is empty in the read or the key", () => {
    const s = scorePlanRead({ walls: KEY.walls }, { walls: KEY.walls });
    expect(s.doors).toMatchObject({ keyCount: 0, readCount: 0, precision: null, recall: null, f1: null, meanPositionErrorMm: null });
    const extraOnly = scorePlanRead(KEY, { walls: KEY.walls });
    expect(extraOnly.doors).toMatchObject({ precision: 0, recall: null, f1: null, extra: ["D-1"] });
  });

  it("scores what readRegisteredPlan returns against its drawn walls", () => {
    // Two faces 200 mm apart (1 unit = 1 mm): one paired wall on the centreline y = 0, 5 m long.
    const vectors: UnderlayVectorData = {
      layers: [{ name: "A-WALL", color: "#000", visible: true }],
      segments: [[0, -100, 5000, -100, 0], [0, 100, 5000, 100, 0]],
      bounds: { minX: 0, minY: -100, maxX: 5000, maxY: 100 },
    };
    const read = readRegisteredPlan(vectors, {
      crop: { minX: -500, minY: -500, maxX: 5500, maxY: 500 }, toleranceMm: 1,
      controls: [{ sheet: { x: 0, y: 0 }, modelMm: { x: 0, y: 0 } }, { sheet: { x: 5000, y: 0 }, modelMm: { x: 5000, y: 0 } }, { sheet: { x: 0, y: 400 }, modelMm: { x: 0, y: 400 } }],
    });
    const s = scorePlanRead(read, { walls: [wall("K", 0, 0, 5000, 0)] });
    expect(s.walls).toMatchObject({ precision: 1, recall: 1, maxEndpointErrorMm: 0 });
    // A readPlanSet level ({ plan }) is read the same way; a whole set is refused.
    expect(scorePlanRead({ plan: read }, { walls: [wall("K", 0, 0, 5000, 0)] }).walls.f1).toBe(1);
    expect(() => scorePlanRead({ levels: [] }, KEY)).toThrow("read is a whole plan set. Score one level at a time: pass set.levels[i].plan.");
  });

  it("refuses a malformed answer key, naming the field", () => {
    expect(() => scorePlanRead(KEY, { walls: [{ start: { x: 0, y: 0 } }] })).toThrow(/^answerKey\.walls\[0\]\.end: /);
    expect(() => scorePlanRead(KEY, { walls: [{ start: { x: 0, y: "a" }, end: { x: 1, y: 1 } }] })).toThrow(/^answerKey\.walls\[0\]\.start\.y: /);
    expect(() => scorePlanRead(KEY, { walls: [] , doors: [{ hinge: { x: 0, y: 0 }, strike: { x: 1, y: 0 }, wallIndex: 3 }] }))
      .toThrow("answerKey.doors[0].wallIndex: 3 is past the last wall (0 walls).");
    expect(() => scorePlanRead(KEY, { walls: [wall("A", 0, 0, 1, 0), wall("A", 0, 1, 1, 1)] })).toThrow('answerKey.walls[1].id: "A" is used twice.');
    expect(() => scorePlanRead(KEY, { walls: [wall("Z", 5, 5, 5, 5)] })).toThrow("answerKey.walls[0]: start and end are the same point.");
    expect(() => scorePlanRead(KEY, "walls")).toThrow(/^answerKey: /);
    expect(() => scorePlanRead(KEY, KEY, { minOverlap: 2 })).toThrow("minOverlap must be a number from 0 to 1.");
    expect(() => scorePlanRead(KEY, KEY, { align: "middle" as never })).toThrow('align must be "none", "centroid" or an offset { x, y } in mm.');
  });
});

describe("solveAssignment", () => {
  // A small fixed pseudo-random sequence, so the cases are the same on every run.
  let seed = 7;
  const next = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  const permutations = (n: number): number[][] => n === 0 ? [[]] : permutations(n - 1).flatMap((p) => Array.from({ length: n }, (_, i) => [...p.slice(0, i), n - 1, ...p.slice(i)]));

  it("finds the least total cost, the same as trying every assignment, up to 7 by 7", () => {
    for (let n = 1; n <= 7; n++) {
      const perms = permutations(n);
      for (let trial = 0; trial < 12; trial++) {
        const cost = Array.from({ length: n }, () => Array.from({ length: n }, () => Math.round(next() * 1000)));
        const best = Math.min(...perms.map((p) => p.reduce((s, c, r) => s + cost[r]![c]!, 0)));
        const got = solveAssignment(cost);
        expect(new Set(got).size).toBe(n);
        expect(got.reduce((s, c, r) => s + cost[r]![c]!, 0)).toBe(best);
      }
    }
  });
});
