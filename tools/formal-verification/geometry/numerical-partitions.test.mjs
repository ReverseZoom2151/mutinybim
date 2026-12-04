import assert from "node:assert/strict";
import { test } from "node:test";
import { cross, sub } from "../../../packages/bim-kernel/src/geometry.ts";
import { clipPolygonToConvex, decomposePolygonConvex, signedPolygonArea } from "../../../packages/bim-kernel/src/drawing/polygon-clip.ts";
import { add, compare, parseRat } from "./rational.mjs";
import { roomCoverage } from "./room-coverage.mjs";

const abs = (n) => n < 0n ? -n : n;
const sign = (n) => n < 0n ? -1 : n > 0n ? 1 : 0;
const points = (coords) => coords.map(([x, y]) => ({ x, y }));

// For integer coordinates <= 2^51 mm, differences are exact in binary64.
// Each product rounds once and the subtraction rounds once, so the error is
// bounded by (2u + u²)(|p| + |q|) < 3u(|p| + |q|), with u = 2^-53.
// The bound itself is checked in BigInt, not in the arithmetic under test.
function determinantObservation(a, b, c) {
  for (const n of [a.x, a.y, b.x, b.y, c.x, c.y]) {
    assert(Number.isInteger(n) && Math.abs(n) <= 2 ** 51);
  }
  const p = (BigInt(b.x) - BigInt(a.x)) * (BigInt(c.y) - BigInt(a.y));
  const q = (BigInt(b.y) - BigInt(a.y)) * (BigInt(c.x) - BigInt(a.x));
  const actual = BigInt(cross(sub(b, a), sub(c, a)));
  const errorScale = 1n << 53n;
  const boundNumerator = 3n * (abs(p) + abs(q));
  return {
    actual, exact: p - q, withinBound: abs(actual - (p - q)) * errorScale <= boundNumerator,
    signSettled: abs(actual) * errorScale > boundNumerator,
  };
}

test("bounded binary64 determinant error against exact integer products, with cancellation controls (#53)", () => {
  let state = 0xb7e15062;
  const next = () => (state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0);
  const coordinate = () => ((next() | 0) * 2 ** 18) + (next() & 0x3ffff);
  let settled = 0;
  let rounded = 0;
  for (let i = 0; i < 2048; i++) {
    const [a, b, c] = points(Array.from({ length: 3 }, () => [coordinate(), coordinate()]));
    const observed = determinantObservation(a, b, c);
    assert(observed.withinBound, `determinant ${i} exceeded the bound`);
    if (observed.actual !== observed.exact) rounded++;
    if (observed.signSettled) {
      settled++;
      assert.equal(sign(observed.actual), sign(observed.exact));
    }
  }
  assert(settled > 2000, "the ordinary sign witness was not exercised");
  assert(rounded > 1000, "the corpus did not exercise rounding");
  for (const n of [2 ** 28, 2 ** 40, 2 ** 50]) {
    const [a, b, c] = points([[0, 0], [n, n - 1], [n - 1, n - 2]]);
    const observed = determinantObservation(a, b, c);
    assert(observed.withinBound);
    assert.equal(observed.exact, -1n);
    assert.equal(observed.actual, 0n);
    assert.equal(observed.signSettled, false, "this case needs an exact sign");
  }
});

const rectangle = (x0, x1, y0, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const floor = { outer: [[0, 0], [8000, 0], [8000, 3000], [3000, 3000], [3000, 8000], [0, 8000]],
  holes: [rectangle(1000, 2000, 1000, 2000)] };
const rooms = [
  { id: "diagonal", outer: [[0, 0], [8000, 0], [0, 8000]] },
  { id: "west", outer: rectangle(0, 3000, 0, 8000) },
  { id: "triple", outer: rectangle(2000, 2500, 1000, 2000) },
];

const areaOf = (ring) => Math.abs(signedPolygonArea(ring));

/** Use the shipping clipper as a primitive. This is not a production coverage API. */
function coverageViaClipping(slab, selected) {
  assert(selected.length <= 3);
  const outer = points(slab.outer);
  const pieces = decomposePolygonConvex(outer);
  const holes = slab.holes.map(points);
  const polygons = selected.map(({ outer: ring }) => points(ring));
  const intersectionArea = (...rings) => {
    const clipped = rings.reduce((subject, clip) => subject.length < 3 ? [] : clipPolygonToConvex(subject, clip));
    return pieces.reduce((sum, piece) => sum + areaOf(clipPolygonToConvex(clipped, piece.vertices)), 0)
      - holes.reduce((sum, hole) => sum + areaOf(clipPolygonToConvex(clipped, hole)), 0);
  };
  const singles = polygons.reduce((sum, polygon) => sum + intersectionArea(polygon), 0);
  let pairs = 0;
  for (let i = 0; i < polygons.length; i++) for (let j = i + 1; j < polygons.length; j++) {
    pairs += intersectionArea(polygons[i], polygons[j]);
  }
  const triples = polygons.length === 3 ? intersectionArea(...polygons) : 0;
  const covered = singles - pairs + triples;
  const total = areaOf(outer) - holes.reduce((sum, hole) => sum + areaOf(hole), 0);
  return [total, covered, total - covered, pairs - 2 * triples];
}

function independentlyCount(selected) {
  // The axis-aligned edges are on the 500 mm grid. Only x+y=8000 cuts
  // unit cells, exactly in half. Sample the two right triangles' barycentres
  // using integer coordinates multiplied by three, counting area once per cell.
  const counts = [0, 0, 0, 0];
  for (let x = 0; x < 8000; x += 500) for (let y = 0; y < 8000; y += 500) {
    for (const offset of [500, 1000]) {
      const a = 3 * x + offset, b = 3 * y + offset;
      if (a > 9000 && b > 9000) continue;
      if (a > 3000 && a < 6000 && b > 3000 && b < 6000) continue;
      const depth = Number(selected.some(({ id }) => id === "diagonal") && a + b < 24000)
        + Number(selected.some(({ id }) => id === "west") && a < 9000)
        + Number(selected.some(({ id }) => id === "triple") && a > 6000 && a < 7500 && b > 3000 && b < 6000);
      counts[0]++;
      counts[depth ? 1 : 2]++;
      if (depth > 1) counts[3]++;
    }
  }
  return counts.map((n) => n * 125_000);
}

function areasAgree(actual, expected, label) {
  assert.equal(actual.length, expected.length);
  actual.forEach((value, i) => assert(Math.abs(value - expected[i]) <= 0.01, `${label}, area ${i}: ${value} != ${expected[i]}`));
}

test("the production clipper agrees with strict rational crossings and handles boundary contact (#54)", () => {
  const clip = points(rectangle(0, 20, -10, 20));
  const cases = [
    { triangle: [[-2, 0], [4, 2], [4, 8]], boundaryY: [2 / 3, 8 / 3], area: 16 },
    { triangle: [[0, 0], [4, 0], [-4, 8]], boundaryY: [0, 4], area: 8 },
    { triangle: [[-4, 0], [0, 2], [-4, 8]], boundaryY: [2], area: 0 },
    { triangle: [[-4, 0], [-1, 2], [-4, 8]], boundaryY: [], area: 0 },
  ];
  for (const { triangle, boundaryY, area } of cases) for (const winding of [triangle, [...triangle].reverse()]) {
    const clipped = clipPolygonToConvex(points(winding), clip);
    assert(clipped.every(({ x }) => x >= -1e-10));
    const hits = clipped.filter(({ x }) => Math.abs(x) < 1e-10).map(({ y }) => y);
    assert(hits.every((y) => boundaryY.some((reference) => Math.abs(y - reference) < 1e-10)));
    assert(boundaryY.every((reference) => hits.some((y) => Math.abs(y - reference) < 1e-10)));
    assert(Math.abs(areaOf(clipped) - area) < 1e-10);
  }
});

test("three-way area partition conserves perforated concave floor area without double-counting (#55)", () => {
  const keys = ["floorArea", "coveredArea", "unclaimedArea", "overlapArea"];
  for (let mask = 0; mask < 8; mask++) {
    const selected = rooms.filter((_, i) => (mask & (1 << i)) !== 0);
    const expected = independentlyCount(selected);
    const exact = roomCoverage({ unit: "mm", slab: floor, rooms: selected });
    assert.equal(exact.status, "checked");
    const [total, covered, unclaimed, overlap] = keys.map((key) => parseRat(exact[key].value));
    assert.equal(compare(add(covered, unclaimed), total), 0);
    assert(compare(overlap, covered) <= 0);
    assert.deepEqual(keys.map((key) => exact[key].value), expected.map(String));
    areasAgree(coverageViaClipping(floor, selected), expected, `mask ${mask}`);
  }
  assert.equal(independentlyCount(rooms)[3], independentlyCount(rooms.slice(0, 2))[3], "a triple-covered region must not add overlap a second time");
});

function remap(transform) {
  return {
    slab: { outer: floor.outer.map(transform), holes: floor.holes.map((ring) => ring.map(transform)) },
    selected: rooms.map(({ id, outer }) => ({ id, outer: outer.map(transform) })),
  };
}

test("planar areas survive a rigid move 10 km away and the oracle exposes loss at an extreme origin (#56)", (t) => {
  const expected = independentlyCount(rooms);
  const rigid = (xOffset, yOffset) => ([x, y]) => [xOffset - y, yOffset + x];
  const near = remap(rigid(10_000_000, -10_000_000));
  areasAgree(coverageViaClipping(near.slab, near.selected), expected, "10 km quarter-turn");

  const x = 900_000_000_000, y = -900_000_000_000;
  const far = remap(rigid(x, y));
  const exact = roomCoverage({ unit: "mm", slab: far.slab, rooms: far.selected });
  assert.equal(exact.status, "checked");
  assert.equal(exact.floorArea.value, String(expected[0]));
  const raw = areaOf(points(far.slab.outer));
  if (Math.abs(raw - (expected[0] + 1_000_000)) > 0.01) {
    t.diagnostic(`Raw shoelace area at the extreme origin loses the 39,000,000 mm² outer area (observed ${raw} mm²).`);
  }
  const local = remap((coordinate) => {
    const [farX, farY] = rigid(x, y)(coordinate);
    return [farX - x, farY - y];
  });
  areasAgree(coverageViaClipping(local.slab, local.selected), expected, "extreme origin after explicit recentering");
});
