// SPDX-License-Identifier: Apache-2.0
import { boxConvex, p3 } from "../src/geometry/convex";
import { linkedClearanceMiss, linkedFaceCrossing } from "../src/geometry/linked-faces";

// Closed 100 mm cube. The top and bottom have two triangles each.
const box = { min: p3(0, 0, 0), max: p3(100, 100, 100) };
const vertices = [0, 100].flatMap(z => [[0,0,z], [100,0,z], [100,100,z], [0,100,z]]);
const faces = [[0,1,2,3], [4,5,6,7], [0,1,5,4], [1,2,6,5], [2,3,7,6], [3,0,4,7]]
  .flatMap(([a,b,c,d]) => [a,b,c, a,c,d].flatMap(i => vertices[i!]!));
const run = (z0: number, z1: number) => [boxConvex({ min: p3(20, 20, z0), max: p3(80, 80, z1) })];

test("a through run gets a witness on the actual face, never the volume centre", () => {
  const contact = linkedFaceCrossing(run(-10, 110), box, faces, 1);
  expect(contact?.z).toBe(0);
  expect(contact?.x).toBeGreaterThan(20);
  expect(contact?.x).toBeLessThan(80);
});

test("containment requires bounds review and a run that only touches the surface does not cross", () => {
  expect(linkedFaceCrossing(run(20, 80), box, faces, 1)).toBeUndefined();
  expect(linkedFaceCrossing(run(-20, 0), box, faces, 1)).toBeNull();
  expect(linkedFaceCrossing(run(-20, 1), box, faces, 1)).toBeNull();
});

test("missing, partial, nonfinite and degenerate faces preserve bounds review even after a valid crossing", () => {
  for (const xyz of [[], faces.slice(0, -1), [...faces, ...Array(9).fill(0)],
    [...faces, 0,0,0, 1,1,1, 2,2,2], [...faces, 0,0,0, 1,0,0, 0,Infinity,0], [...faces, 0,0,0, 1,0,0, 0,NaN,0]]) {
    expect(linkedFaceCrossing(run(-10, 110), box, xyz, 1)).toBeUndefined();
  }
});

// Reverse the bottom of the open-surface fixture so every edge now
// has exactly one reverse, unlike the original unoriented faces.
const closed = [...[3,2,1, 3,1,0].flatMap(i => vertices[i]!), ...faces.slice(18)];

test("keep review when only the tolerance projects past a closed deck", () => {
  for (const kind of ["run", "fitting"] as const) {
    const check = (lo: number, hi: number) => linkedFaceCrossing(run(lo, hi), box, closed, 1, kind);
    expect(check(-0.5, 50)).toBeUndefined();
    expect(check(50, 101)).toBeUndefined();
    expect(check(-1.1, 50)?.z).toBe(0);
    expect(check(50, 101.1)?.z).toBe(100);
    expect(check(-50, 1)).toBeNull();
    expect(check(99.5, 150)).toBeNull();
  }
  const pieces = [...run(-50, 1), ...run(50, 100.5)];
  expect(linkedFaceCrossing(run(20, 21), box, closed, 1, "fitting")).toBeUndefined();
  expect(linkedFaceCrossing([...run(20, 21), ...run(50, 150)], box, closed, 1, "fitting")?.z).toBe(100);
  expect(linkedFaceCrossing(pieces, box, closed, 1, "fitting")).toBeUndefined();
  expect(linkedFaceCrossing([...pieces, ...run(50, 150)], box, closed, 1, "fitting")?.z).toBe(100);
  expect(linkedClearanceMiss(run(20, 80)[0]!, box, closed)).toBe(false);
});

test("separate solids clear the gap only for known service shapes and never for an enclosed clearance zone", () => {
  const gap = { min: p3(0, 0, 0), max: p3(300, 100, 100) };
  const deck = [...closed, ...closed.map((v, i) => i % 3 === 0 ? v + 200 : v)];
  const piece = boxConvex({ min: p3(100.4, 20, 20), max: p3(160, 80, 80) });
  expect(linkedFaceCrossing([piece], gap, deck, 1, "fitting")).toBeNull();
  expect(linkedFaceCrossing([{ ...piece, facetMm: 0.5 }], gap, deck, 1, "fitting")).toBeUndefined();
  expect(linkedFaceCrossing([{ ...piece, normals: [] }], gap, deck, 1, "fitting")).toBeUndefined();
  expect(linkedFaceCrossing([], gap, deck, 1, "fitting")).toBeUndefined();
  expect(linkedClearanceMiss(piece, gap, deck)).toBe(false);
});
