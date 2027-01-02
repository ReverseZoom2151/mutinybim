/**
 * @jest-environment node
 *
 * Storeys and slabs from a scan (#5279, slice 5): a synthetic two-storey LAS file written with writeLas12, read the
 * way a run reads it, then its horizontal surfaces, slabs, storey ranges and wall base and height. Synthetic only.
 */
import { fitScanStoreys, readScanCloud, writeLas12, type ScanLink } from "../src";

const LINK: ScanLink = { id: "scan", label: "Two storeys", digest: `sha384:${"0".repeat(96)}`, format: "las", units: "m", basis: { kind: "file_origin" } };

function seeded(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return (sigma: number) => sigma * Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next());
}

/**
 * An 8 m by 6 m box, metres: floor 1 at 0, its ceiling at 2.8, a 250 mm slab, floor 2 at 3.05 and its ceiling at
 * 5.85. Walls round the inside of each storey. `surfaces` picks which horizontal surfaces the scan saw.
 */
function twoStoreys(surfaces: readonly number[] = [0, 2.8, 3.05, 5.85]): [number, number, number][] {
  const noise = seeded(5279);
  const out: [number, number, number][] = [];
  const put = (x: number, y: number, z: number) => out.push([x + noise(0.002), y + noise(0.002), z + noise(0.003)]);
  for (const z of surfaces) for (let x = 0.1; x < 7.95; x += 0.2) for (let y = 0.1; y < 5.95; y += 0.2) put(x, y, z);
  for (const [z0, z1] of [[0.15, 2.7], [3.2, 5.75]] as const) {
    for (let z = z0; z < z1; z += 0.15) {
      for (let x = 0; x <= 8; x += 0.1) { put(x, 0, z); put(x, 6, z); }
      for (let y = 0.1; y < 6; y += 0.1) { put(0, y, z); put(8, y, z); }
    }
  }
  return out;
}

const sample = (points: [number, number, number][]) => readScanCloud(writeLas12(points), LINK).points;
const STATED = { bottomSlabThicknessMm: 300, topSlabThicknessMm: 400 } as const;

describe("storeys and slabs from a scan", () => {
  const fit = fitScanStoreys(sample(twoStoreys()), STATED);

  it("finds the four horizontal surfaces at their median heights", () => {
    if (fit.status !== "fitted") throw new Error(fit.detail);
    expect(fit.surfaces.map((s) => s.elevationMm)).toEqual([0, 2800, 3050, 5850].map((z) => expect.closeTo(z, -1)));
    expect(fit.histogram.binHeightMm).toBe(150);
    expect(fit.histogram.thresholdCount).toBeCloseTo(0.6 * Math.max(...fit.histogram.counts), 1);
  });

  it("pairs the ceiling below and the floor above into one slab with the thickness between them", () => {
    if (fit.status !== "fitted") throw new Error(fit.detail);
    expect(fit.slabs.map((s) => s.thicknessFrom)).toEqual(["stated_bottom", "paired", "stated_top"]);
    const [bottom, middle, top] = fit.slabs;
    expect(middle?.surfaces).toEqual([1, 2]);
    expect(middle?.thicknessMm).toBeGreaterThan(240);
    expect(middle?.thicknessMm).toBeLessThan(260);
    // The bottom and top slabs take the thicknesses the person stated: the scan sees one face of each.
    expect(bottom).toMatchObject({ thicknessMm: 300, topMm: fit.surfaces[0]?.elevationMm });
    expect(top).toMatchObject({ thicknessMm: 400, bottomMm: fit.surfaces[3]?.elevationMm });
    // Convex outlines of the 8 m by 6 m floor points, inside the walls.
    for (const s of fit.slabs) expect(s.areaMm2 / 1e6).toBeGreaterThan(40);
  });

  it("splits the height into storeys with a margin, a level at each floor slab's top and wall base and height", () => {
    if (fit.status !== "fitted") throw new Error(fit.detail);
    const [bottom, middle, top] = fit.slabs;
    expect(fit.storeys).toHaveLength(2);
    const [one, two] = fit.storeys;
    expect(one).toMatchObject({ levelElevationMm: bottom?.topMm, fromMm: (bottom?.topMm ?? 0) - 100, toMm: (middle?.bottomMm ?? 0) + 100, floorSlab: 0, ceilingSlab: 1 });
    expect(two).toMatchObject({ levelElevationMm: middle?.topMm, fromMm: (middle?.topMm ?? 0) - 100, toMm: (top?.bottomMm ?? 0) + 100 });
    expect(one?.pointCount).toBeGreaterThan(0);
    // Through the slab: the bottom storey stands on the bottom slab's underside, the next on its floor slab's top,
    // and each runs up through the slab above.
    expect(one).toMatchObject({ wallBaseMm: bottom?.bottomMm, wallTopMm: middle?.topMm });
    expect(two).toMatchObject({ wallBaseMm: middle?.topMm, wallTopMm: top?.topMm });
    expect(two?.wallHeightMm).toBe((top?.topMm ?? 0) - (middle?.topMm ?? 0));
  });

  it("gives the clear height between slabs under the clear rule", () => {
    const clear = fitScanStoreys(sample(twoStoreys()), { ...STATED, wallRule: "clear" });
    if (clear.status !== "fitted") throw new Error(clear.detail);
    const [one] = clear.storeys;
    expect(one).toMatchObject({ wallBaseMm: clear.slabs[0]?.topMm, wallTopMm: clear.slabs[1]?.bottomMm });
    expect(one?.wallHeightMm).toBeCloseTo(2800, -1);
  });

  it("ends on a paired slab when the scan never saw the top storey's ceiling", () => {
    const open = fitScanStoreys(sample(twoStoreys([0, 2.8, 3.05])), STATED);
    if (open.status !== "fitted") throw new Error(open.detail);
    expect(open.slabs.map((s) => s.thicknessFrom)).toEqual(["stated_bottom", "paired"]);
    expect(open.storeys).toHaveLength(1);
  });

  it("refuses a single plane, too few points and a pair too far apart, naming why", () => {
    const single = fitScanStoreys(sample(twoStoreys([0]).filter(([, , z]) => z < 0.05)), STATED);
    expect(single).toMatchObject({ status: "refused", reason: "single_plane" });
    if (single.status === "refused") expect(single.surfaces).toHaveLength(1);
    expect(fitScanStoreys([0, 0, 0, 1, 1, 1], STATED)).toMatchObject({ status: "refused", reason: "too_few_points", histogram: null });
    expect(fitScanStoreys(sample(twoStoreys()), { ...STATED, maxSlabThicknessMm: 200 })).toMatchObject({ status: "refused", reason: "slab_too_thick" });
    // Walls as dense as the floors: the fullest bins run the whole storey height, so no bin stands out as a surface.
    const walls = twoStoreys([0]).filter(([, , z]) => z < 2.75);
    const dense = walls.flatMap(([x, y, z]) => (z > 0.1 && z < 2.75 ? [[x, y, z], [x + 0.03, y, z + 0.05], [x, y + 0.03, z + 0.1]] : [[x, y, z]]) as [number, number, number][]);
    expect(fitScanStoreys(sample(dense), STATED)).toMatchObject({ status: "refused", reason: "no_horizontal_surface" });
  });

  it("refuses thicknesses and options out of range", () => {
    const points = sample(twoStoreys());
    expect(() => fitScanStoreys(points, { ...STATED, bottomSlabThicknessMm: 0 })).toThrow(/bottom slab/);
    expect(() => fitScanStoreys(points, { ...STATED, topSlabThicknessMm: Number.NaN })).toThrow(/top slab/);
    expect(() => fitScanStoreys(points, { ...STATED, peakFraction: 1 })).toThrow(/peak fraction/);
  });

  it("is deterministic", () => {
    expect(fitScanStoreys(sample(twoStoreys()), STATED)).toEqual(fit);
  });
});

it("rejects incomplete samples, excessive histogram sizes and unknown wall rules", () => {
  const points = sample(twoStoreys());
  expect(() => fitScanStoreys([...points, 2], STATED)).toThrow(/triples/);
  expect(() => fitScanStoreys([...points, Infinity, 3, 2], STATED)).toThrow(/finite/);
  expect(() => fitScanStoreys(points, { ...STATED, binHeightMm: 0.00001 })).toThrow(/height bins/);
  expect(() => fitScanStoreys(points, { ...STATED, wallRule: "typo" as "clear" })).toThrow(/wall rule/);
});

it("does not invent a rectangular slab from two diagonal scan lines", () => {
  const xy = Array.from({ length: 120 }, (_, k) => 100 * k);
  const points = [0, 3000].flatMap(z => xy.flatMap(x => [x, x, z]));
  expect(fitScanStoreys(points, STATED)).toMatchObject({ status: "refused", reason: "no_horizontal_surface" });
});

it("counts overlapping open storey ranges exactly once per range", () => {
  const points = sample(twoStoreys());
  for (const marginMm of [0, 500]) {
    const fit = fitScanStoreys(points, { ...STATED, marginMm });
    if (fit.status !== "fitted") throw new Error(fit.detail);
    for (const { fromMm, toMm, pointCount } of fit.storeys) {
      expect(pointCount).toBe(points.filter((v, i) => i % 3 === 2 && v > fromMm && v < toMm).length);
    }
  }
});

it("fits a 152 m high LAS sample without spreading a 152001-bin histogram into a call", () => {
  const cloud = [0, 152].flatMap(z => Array.from({ length: 7500 }, (_, i): [number, number, number] => [i % 100, Math.floor(i / 100), z]));
  const fit = fitScanStoreys(sample(cloud), { ...STATED, binHeightMm: 1 });
  expect(fit.status).toBe("fitted");
  expect(fit.histogram?.counts.length).toBe(152_001);
  expect(fit.histogram?.thresholdCount).toBe(4500);
});

it("refuses two horizontal LAS scanlines even if each one contains 150 points", () => {
  const cloud = [0, 3].flatMap(z => Array.from({ length: 150 }, (_, i): [number, number, number] => [i * 0.1, 2, z]));
  expect(fitScanStoreys(sample(cloud), STATED)).toMatchObject({ status: "refused", reason: "no_horizontal_surface" });
});
