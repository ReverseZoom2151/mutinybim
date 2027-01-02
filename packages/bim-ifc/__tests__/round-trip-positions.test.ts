/**
 * @jest-environment node
 *
 * Position drift on the round-trip score (`positions`): each present object's position against the rest of the model,
 * so a move or a turn of the whole export isn't counted and one object moved from the others is. The export is a
 * hand-written file of the same objects, written again with the whole model and one object moved as a test asks
 * (`exportModel`), and once the real export, as a control.
 */
import { meshFileBodies } from "@permitzip/bim-kernel";
import {
  IFC_ROUND_TRIP_NOT_COMPARED, IFC_ROUND_TRIP_NOT_COMPARED_WITH_POSITIONS, compareIfcRoundTripScores, fitDrift, isIfcRoundTripScore, scoreIfcRoundTrip,
  type IfcRoundTripScore, type RoundTripExport, type ScoreIfcRoundTripOptions,
} from "../src";
import { IfcText } from "./i9-fixtures";
import { outlineOf } from "../src/round-trip-positions";

const DIGEST = `sha384:${"b".repeat(96)}`;
const run = (text: string, opts: Partial<ScoreIfcRoundTripOptions> = {}) => scoreIfcRoundTrip(text, { fileName: "drift.ifc", digest: DIGEST, ...opts }).score;
const always = (text: string) => (): RoundTripExport => ({ text, globalIds: {}, warnings: [] });

interface Move { readonly dx?: number; readonly dy?: number; readonly dz?: number; readonly deg?: number }

/** Columns and an L-shaped slab piece on one level, with the whole model moved by `whole` and the object named `nudged` moved `by` after that. */
function model(whole: Move = {}, nudged?: { readonly name: string; readonly by: readonly [number, number, number] }): string {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const a = ((whole.deg ?? 0) * Math.PI) / 180, cos = Math.cos(a), sin = Math.sin(a);
  const put = (name: string, at: readonly [number, number, number], shape: number, axisDeg = 0) => {
    const extra = nudged?.name === name ? nudged.by : [0, 0, 0];
    const x = at[0] * cos - at[1] * sin + (whole.dx ?? 0) + (extra[0] ?? 0);
    const y = at[0] * sin + at[1] * cos + (whole.dy ?? 0) + (extra[1] ?? 0);
    const z = at[2] + (whole.dz ?? 0) + (extra[2] ?? 0);
    const turn = a + (axisDeg * Math.PI) / 180;
    t.product("Level 1", "IFCCOLUMN", name, [x, y, z], shape, ".COLUMN.", { axis: [Math.cos(turn), Math.sin(turn), 0] });
  };
  const column = () => t.body([t.extrude(t.rect(400, 400), 3000)]);
  // Not symmetric about its box's centre: turning it moves that centre unless the box is taken in the turned axes.
  const ell = () => t.body([t.extrude(t.polygon([[0, 0], [2000, 0], [2000, 500], [500, 500], [500, 1500], [0, 1500]]), 300)]);
  put("C1", [0, 0, 0], column());
  put("C2", [6000, 0, 0], column());
  put("C3", [6000, 8000, 0], column(), 30);
  put("C4", [0, 8000, 0], column());
  put("L1", [2500, 3000, 3000], ell(), 15);
  return t.text();
}

const driftOf = (s: IfcRoundTripScore, name: string): number => {
  const d = s.positions?.objects.find((o) => o.name === name);
  if (!d) throw new Error(`no drift for ${name}`);
  return d.driftMm;
};

afterEach(() => meshFileBodies.clear());

describe("round-trip score: position drift", () => {
  it("counts no drift when the whole export is shifted", () => {
    const s = run(model(), { exportModel: always(model({ dx: 12_345.6, dy: -789, dz: 250 })), positions: true });
    expect(s.counts.present).toBe(5);
    expect(s.positions).toMatchObject({ toleranceMm: 1, measured: 5, notMeasured: 0, byBody: 5, byPlacement: 0, fittedTo: 5, maxMm: 0, meanMm: 0, over: 0 });
    expect(s.positions?.wholeModel).toEqual({ dxMm: 12_345.6, dyMm: -789, dzMm: 250, rotationDeg: 0 });
    expect(s.notCompared).toBe(IFC_ROUND_TRIP_NOT_COMPARED_WITH_POSITIONS);
    expect(isIfcRoundTripScore(JSON.parse(JSON.stringify(s)))).toBe(true);
  });

  it("counts no drift when the whole export is turned about the vertical, L-shaped bodies too", () => {
    const s = run(model(), { exportModel: always(model({ deg: 37, dx: 500, dy: 900 })), positions: true });
    expect(s.positions).toMatchObject({ measured: 5, maxMm: 0, over: 0 });
    expect(s.positions?.wholeModel?.rotationDeg).toBeCloseTo(37, 6);
    expect(s.positions?.wholeModel).toMatchObject({ dxMm: 500, dyMm: 900, dzMm: 0 });
  });

  it("flags one object moved 5 mm from the rest, and no other, in a shifted and turned export", () => {
    const s = run(model(), { exportModel: always(model({ deg: -12, dx: 3000, dy: 40, dz: 10 }, { name: "C3", by: [3, 4, 0] })), positions: true });
    expect(driftOf(s, "C3")).toBeCloseTo(5, 3);
    for (const name of ["C1", "C2", "C4", "L1"]) expect(driftOf(s, name)).toBe(0);
    expect(s.positions).toMatchObject({ over: 1, fittedTo: 4, maxMm: 5 });
    expect(s.positions?.objects.find((o) => o.name === "C3")?.over).toBe(true);
    expect(s.notes.some((n) => n.includes("1 of 5 measured objects moved more than 1 mm"))).toBe(true);
  });

  it("keeps a move within the tolerance, and flags it over a tighter one", () => {
    const moved = model({}, { name: "L1", by: [0, 0, 0.6] });
    expect(run(model(), { exportModel: always(moved), positions: true }).positions?.over).toBe(0);
    const tight = run(model(), { exportModel: always(moved), positions: { toleranceMm: 0.1 } });
    expect(tight.positions?.over).toBe(1);
    expect(driftOf(tight, "L1")).toBeGreaterThan(0.1);
  });

  it("does not let one object's own movement hide a small excess or round it to a pass", () => {
    for (const by of [1, 1.0004, 1.1, 1.2504]) {
      const s = run(model(), { exportModel: always(model({}, { name: "C3", by: [0, 0, by] })), positions: true });
      expect(s.positions?.over).toBe(by > 1 ? 1 : 0);
      if (by > 1) {
        expect(driftOf(s, "C3")).toBeGreaterThan(1);
        expect(driftOf(s, "C1")).toBe(0);
      }
      expect(isIfcRoundTripScore(JSON.parse(JSON.stringify(s)))).toBe(true);
    }
  });

  it("refuses an inconsistent count or a measured score without the fitted move", () => {
    const s = run(model(), { exportModel: always(model()), positions: true });
    for (const patch of [{ notMeasured: 1 }, { fittedTo: -1 }, { fittedTo: 2 }, { wholeModel: null }]) {
      expect(isIfcRoundTripScore({ ...s, positions: { ...s.positions, ...patch } })).toBe(false);
    }
  });

  it("is off by default: the score has no positions and says position wasn't compared", () => {
    const s = run(model(), { exportModel: always(model({}, { name: "C3", by: [50, 0, 0] })) });
    expect(s.positions).toBeUndefined();
    expect(s.notCompared).toBe(IFC_ROUND_TRIP_NOT_COMPARED);
  });

  it("gives no drift for fewer than three objects, and says why", () => {
    const place = (dx: number) => {
      const u = IfcText.start();
      u.storey("Level 1", 0);
      for (const [n, x] of [["A", 0], ["B", 5000]] as const) u.product("Level 1", "IFCCOLUMN", n, [x + dx, 0, 0], u.body([u.extrude(u.rect(400, 400), 3000)]), ".COLUMN.");
      return u.text();
    };
    const s = run(place(0), { exportModel: always(place(7)), positions: true });
    expect(s.positions).toMatchObject({ measured: 0, notMeasured: 2, wholeModel: null, maxMm: null, objects: [] });
    expect(s.notes.some((n) => n.startsWith("Only 2 objects could be measured"))).toBe(true);
    expect(fitDrift([])).toBeNull();
  });

  it("measures the real export of a file as staying in place", () => {
    const s = run(model(), { positions: true });
    expect(s.counts.present).toBeGreaterThanOrEqual(4);
    expect(s.positions?.measured).toBe(s.counts.present);
    expect(s.positions?.over).toBe(0);
    expect(s.positions?.maxMm).toBeLessThanOrEqual(1);
  });

  it("refuses a saved score whose drift was edited alone, and reports an object newly over the tolerance", () => {
    const before = run(model(), { exportModel: always(model({ dx: 100 })), positions: true });
    const after = run(model(), { exportModel: always(model({ dx: 100 }, { name: "C2", by: [0, 0, 20] })), positions: true });
    const saved = JSON.parse(JSON.stringify(after));
    saved.positions.objects[0].driftMm = 99;
    expect(isIfcRoundTripScore(saved)).toBe(false);
    const recounted = JSON.parse(JSON.stringify(after));
    recounted.positions.over = 0;
    expect(isIfcRoundTripScore(recounted)).toBe(false);
    const c = compareIfcRoundTripScores(before, after);
    expect(c.mismatch).toEqual([]);
    expect(c.objectsWorse).toEqual([expect.objectContaining({ name: "C2", change: "moved 20 mm from the rest of the model (was 0 mm, within 1 mm)" })]);
    expect(compareIfcRoundTripScores(after, before).objectsWorse).toEqual([]);
    const other = run(model(), { exportModel: always(model({ dx: 100 })), positions: { toleranceMm: 2 } });
    expect(compareIfcRoundTripScores(before, other).mismatch).toEqual([expect.stringContaining("different tolerances")]);
  });
});

describe("position fit controls", () => {
  const point = (x: number, y: number) => ({ x, y, z: 0 });
  const single = (x: number, y: number) => outlineOf([point(x, y)])!;
  const corners = [single(0, 0), single(6000, 0), single(6000, 8000), single(0, 8000)];

  it("retains three anchors when one of four objects moves", () => {
    const pairs = corners.map((original, i) => ({ original, exported: i === 1 ? single(6003, 4) : original }));
    expect(fitDrift(pairs)).toMatchObject({ fittedTo: 3, driftMm: [0, 5, 0, 0] });
  });

  it("measures the rounded bend, independent of how it was written", () => {
    const a = 200 / Math.SQRT2, y = 1000 - 200 * (Math.SQRT2 - 1);
    const start = point(0, 0), end = point(2000, 0);
    const original = outlineOf([], [{ pointsMm: [start, point(1000, 1000), end], radiusMm: 10, filletRadiusMm: 200 }])!;
    const arc = outlineOf([], [{
      pointsMm: [start, point(1000 - a, 1000 - a), point(1000, y), point(1000 + a, 1000 - a), end],
      radiusMm: 10, arcs: [{ start: 1, end: 3, sweepRad: Math.PI / 2 }],
    }])!;
    for (const exported of [arc, single(1000, y / 2)]) {
      const pairs = corners.map(c => ({ original: c, exported: c }));
      expect(fitDrift([...pairs, { original, exported }])?.driftMm).toEqual([0, 0, 0, 0, 0]);
    }
  });

  it("fits rotated stacked L profiles whose original boxes have one plan centre", () => {
    const shape = [[-1000,-750],[1000,-750],[1000,-250],[-500,-250],[-500,750],[-1000,750]] as const;
    const rotated = (deg: number, z: number) => {
      const a = deg * Math.PI / 180;
      return outlineOf(shape.map(([x,y]) => ({ x: x * Math.cos(a) - y * Math.sin(a), y: x * Math.sin(a) + y * Math.cos(a), z })))!;
    };
    const pairs = [0, 90, 180, 270].map((d, i) => ({ original: rotated(d, i * 3000), exported: rotated(d + 37, i * 3000) }));
    const centre = single(0, 0);
    expect(fitDrift([...pairs, { original: centre, exported: centre }])).toMatchObject({ move: { rotationDeg: 37 }, driftMm: [0,0,0,0,0] });
  });

  it("rejects a stored measurement without a matching source identity", () => {
    const score = run(model(), { exportModel: always(model()), positions: true });
    const saved = JSON.parse(JSON.stringify(score));
    const row = saved.positions.objects[0];
    delete row.globalId;
    row.stepId = 999999;
    expect(isIfcRoundTripScore(saved)).toBe(false);
  });
});
