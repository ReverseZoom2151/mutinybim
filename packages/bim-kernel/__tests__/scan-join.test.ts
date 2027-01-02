/**
 * @jest-environment node
 *
 * Join wall candidates (#5279, slice 6): collinear pieces merge, L and T junction ends snap onto each other's axes,
 * open ends run on to a nearby wall, far ends are left alone and reported open, and the result doesn't depend on the
 * order the candidates come in.
 */
import { joinWallCandidates, type JoinWallInput } from "../src";

function w(x0: number, y0: number, x1: number, y1: number, thicknessMm: number | null = 200, extra: Partial<JoinWallInput> = {}): JoinWallInput {
  return { start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thicknessMm, faces: thicknessMm === null ? 1 : 2, residualMm: 2, confidence: 0.8, pointCount: 100, ...extra };
}

describe("joinWallCandidates", () => {
  it("snaps both ends of an L corner to where the axes cross", () => {
    const r = joinWallCandidates([w(0, 0, 3000, 0), w(3080, 80, 3080, 2000)]);
    expect(r.walls.map((x) => [x.start, x.end])).toEqual([
      [{ x: 0, y: 0 }, { x: 3080, y: 0 }],
      [{ x: 3080, y: 0 }, { x: 3080, y: 2000 }],
    ]);
    expect(r.junctions).toEqual([{ kind: "L", walls: [0, 1], at: { x: 3080, y: 0 } }]);
    expect(r.actions.filter((a) => a.kind === "snap")).toHaveLength(2);
    expect(r.open.map((o) => o.at)).toEqual([{ x: 0, y: 0 }, { x: 3080, y: 2000 }]);
  });

  it("snaps a corner whose walls run past each other back to the crossing", () => {
    const r = joinWallCandidates([w(0, 0, 3150, 0), w(3000, -120, 3000, 2000)]);
    expect(r.walls[0]?.end).toEqual({ x: 3000, y: 0 });
    expect(r.walls[1]?.start).toEqual({ x: 3000, y: 0 });
    expect(r.junctions.map((j) => j.kind)).toEqual(["L"]);
  });

  it("snaps a T stem onto the through wall's axis and leaves the through wall alone", () => {
    const through = w(0, 0, 6000, 0);
    const r = joinWallCandidates([w(3000, 120, 3000, 2000, 100), through]);
    expect(r.walls[0]).toMatchObject({ start: through.start, end: through.end, sources: [1] });
    expect(r.walls[1]).toMatchObject({ start: { x: 3000, y: 0 }, end: { x: 3000, y: 2000 }, sources: [0] });
    expect(r.actions).toEqual([{ kind: "snap", wall: 1, end: "start", to: 0, movedMm: 120, at: { x: 3000, y: 0 } }]);
    expect(r.junctions).toEqual([{ kind: "T", walls: [1, 0], at: { x: 3000, y: 0 } }]);
  });

  it("merges collinear pieces across a gap up to the gap tolerance, and no further", () => {
    const pieces = [w(0, 0, 2000, 0, 200, { pointCount: 80 }), w(2300, 6, 4000, 4, 196, { pointCount: 60 })];
    const r = joinWallCandidates(pieces);
    expect(r.walls).toHaveLength(1);
    expect(r.walls[0]).toMatchObject({ start: { x: 0, y: 2 }, end: { x: 4000, y: 2 }, lengthMm: 4000, thicknessMm: 198, pointCount: 140, sources: [0, 1] });
    expect(r.actions).toEqual([{ kind: "merge", wall: 0, sources: [0, 1], gapsMm: [300] }]);
    expect(joinWallCandidates(pieces, { gapMm: 250 }).walls).toHaveLength(2);
  });

  it("merges overlapping and chained pieces into one wall", () => {
    const r = joinWallCandidates([w(0, 0, 1500, 0), w(1200, 3, 2800, 3), w(3000, -2, 4500, -2)]);
    expect(r.walls).toHaveLength(1);
    expect(r.walls[0]?.sources).toEqual([0, 1, 2]);
    expect(r.walls[0]?.start.x).toBe(0);
    expect(r.walls[0]?.end.x).toBe(4500);
  });

  it("keeps in-line pieces apart when their thickness, faces seen or line differ", () => {
    expect(joinWallCandidates([w(0, 0, 2000, 0, 200), w(2100, 0, 4000, 0, 100)]).walls).toHaveLength(2);
    expect(joinWallCandidates([w(0, 0, 2000, 0, 200), w(2100, 0, 4000, 0, null)]).walls).toHaveLength(2);
    // Parallel, a wall's thickness apart: two walls, not one.
    expect(joinWallCandidates([w(0, 0, 2000, 0), w(0, 300, 2000, 300)]).walls).toHaveLength(2);
    // 10 degrees apart: not collinear.
    expect(joinWallCandidates([w(0, 0, 2000, 0), w(2100, 0, 2100 + 2000 * Math.cos(Math.PI / 18), 2000 * Math.sin(Math.PI / 18))]).walls).toHaveLength(2);
  });

  it("reports two walls that meet end to end in line without merging as an I junction", () => {
    const r = joinWallCandidates([w(0, 0, 2000, 0, 200), w(2000, 0, 4000, 0, 100)]);
    expect(r.junctions).toEqual([{ kind: "I", walls: [0, 1], at: { x: 2000, y: 0 } }]);
  });

  it("runs an open end on to a wall within the extend distance", () => {
    const r = joinWallCandidates([w(0, 0, 4000, 0), w(2000, 400, 2000, 2000, 100)]);
    expect(r.walls[1]?.start).toEqual({ x: 2000, y: 0 });
    expect(r.actions).toEqual([{ kind: "extend", wall: 1, end: "start", to: 0, movedMm: 400, at: { x: 2000, y: 0 } }]);
    expect(r.junctions.map((j) => j.kind)).toEqual(["T"]);
    expect(joinWallCandidates([w(0, 0, 4000, 0), w(2000, 400, 2000, 2000, 100)], { extendMm: 0 }).walls[1]?.start).toEqual({ x: 2000, y: 400 });
  });

  it("runs two open ends to the corner where their lines meet", () => {
    const r = joinWallCandidates([w(0, 0, 3000, 0), w(3400, 400, 3400, 3000)]);
    expect(r.walls.map((x) => [x.start, x.end])).toEqual([
      [{ x: 0, y: 0 }, { x: 3400, y: 0 }],
      [{ x: 3400, y: 0 }, { x: 3400, y: 3000 }],
    ]);
    expect(r.actions.map((a) => a.kind)).toEqual(["extend", "extend"]);
    expect(r.junctions).toEqual([{ kind: "L", walls: [0, 1], at: { x: 3400, y: 0 } }]);
  });

  it("puts an extension back when the corner it ran to is not met", () => {
    // B's start could meet A at a corner, but runs to C first, so A would stop in the air: A stays where it was.
    // C lies 250 mm below B: too far to snap to, near enough to run to.
    const r = joinWallCandidates([w(0, 0, 3000, 0), w(3400, 400, 3400, 3000), w(3300, 150, 3800, 150, 100)]);
    const a = r.walls.find((x) => x.sources[0] === 0);
    expect(a?.end).toEqual({ x: 3000, y: 0 });
    expect(r.walls.find((x) => x.sources[0] === 1)?.start).toEqual({ x: 3400, y: 150 });
    expect(r.actions).toEqual([expect.objectContaining({ kind: "extend", movedMm: 250, at: { x: 3400, y: 150 } })]);
    expect(r.open.some((o) => o.at.x === 3000 && o.at.y === 0)).toBe(true);
  });

  it("leaves ends far from any other wall where they are and reports them open", () => {
    const input = [w(0, 0, 2000, 0), w(5000, 1000, 5000, 3000), w(0, 4000, 2000, 4000, null)];
    const r = joinWallCandidates(input);
    expect(r.actions).toEqual([]);
    expect(r.junctions).toEqual([]);
    // Equal lengths: west to east, then south to north.
    expect(r.walls.map((x) => [x.start, x.end])).toEqual([0, 2, 1].map((i) => [input[i]!.start, input[i]!.end]));
    expect(r.open).toHaveLength(6);
  });

  it("joins a plan shaped like Cloud2BIM's sample walls: diagonals and 100 mm near misses", () => {
    // Upstream's get_sample_walls in mm: a 12 m by 3 m room with a slanted east end, a diagonal brace, and ends that
    // stop 100 mm (snapped) or 400 mm (extended) short of the wall they meet.
    const r = joinWallCandidates([
      w(100, 0, 10000, 0), w(10000, 0, 12000, 3000), w(12000, 3000, 0, 3000), w(0, 3000, 0, 100),
      w(0, 3000, 3000, 0), w(4000, 0, 4000, 2600), w(7000, 100, 7000, 3000), w(10000, 0, 10000, 3000),
    ]);
    const bySource = (i: number) => r.walls.find((x) => x.sources[0] === i)!;
    expect(bySource(0).start).toEqual({ x: 0, y: 0 });
    expect(bySource(3).end).toEqual({ x: 0, y: 0 });
    expect(bySource(5).end).toEqual({ x: 4000, y: 3000 });
    expect(bySource(6).start).toEqual({ x: 7000, y: 0 });
    expect(r.actions.map((a) => a.kind).sort()).toEqual(["extend", "snap", "snap", "snap"]);
    expect(r.open).toEqual([]);
    expect(r.junctions.filter((j) => j.kind === "T").map((j) => r.walls[j.walls[0]]!.sources[0]).sort()).toEqual([4, 5, 5, 6, 6, 7]);
  });

  it("is deterministic and doesn't depend on the candidates' order", () => {
    const input = [
      w(-3, 0, 6004, 2), w(0, 4001, 5998, 3999), w(-2, -4, 1, 3998), w(6002, 5, 6001, 4003),
      w(3500, 108, 3500, 1002, 100), w(3501, 1925, 3499, 3900, 100), w(1200, 2600, 2800, 2600, null),
    ];
    const a = joinWallCandidates(input, { gapMm: 1000 });
    expect(joinWallCandidates(input, { gapMm: 1000 })).toEqual(a);
    const shuffled = [4, 1, 6, 0, 3, 5, 2].map((i) => input[i]!);
    const b = joinWallCandidates(shuffled, { gapMm: 1000 });
    expect(b.walls.map(({ sources: _s, ...rest }) => rest)).toEqual(a.walls.map(({ sources: _s, ...rest }) => rest));
    expect(b.junctions).toEqual(a.junctions);
    expect(b.open).toEqual(a.open);
    // A closed room with a partition: four L corners, two T ends, the partition merged across its door.
    expect(a.walls).toHaveLength(6);
    expect(a.junctions.filter((j) => j.kind === "L")).toHaveLength(4);
    expect(a.junctions.filter((j) => j.kind === "T")).toHaveLength(2);
    expect(a.open).toHaveLength(2); // the free-standing one-face wall
  });

  it("leaves the wall intact when both ends would snap to one crossing, in either direction", () => {
    for (const short of [w(0, 0, 600, 0), w(600, 0, 0, 0)]) {
      const r = joinWallCandidates([short, w(300, -2000, 300, 2000)], { snapMm: 400 });
      expect(r.walls[1]).toMatchObject({ start: short.start, end: short.end, lengthMm: 600 });
      expect(r.actions).toEqual([]);
      expect(r.junctions).toEqual([]);
      expect(r.open).toHaveLength(4);
    }
  });

  it("accepts two distinct snaps but never reduces a wall below 1 mm", () => {
    const join = (x: number) => joinWallCandidates([
      w(0, 0, 600, 0), w(300, -2000, 300, 2000), w(x, -2000, x, 2000, 100),
    ], { snapMm: 400 });
    expect(join(300.8).walls[2]?.lengthMm).toBe(600);
    const good = join(450);
    expect(good.walls[2]).toMatchObject({ start: { x: 300, y: 0 }, end: { x: 450, y: 0 }, lengthMm: 150 });
    expect(good.actions).toHaveLength(2);
    expect(good.junctions.map((j) => j.kind)).toEqual(["T", "T"]);
    expect(() => joinWallCandidates([w(-0.4, -0.4, 0.4, 0.4)])).toThrow("after rounding");
  });

  it("reports an open end when its snap partner chose a nearer crossing", () => {
    const r = joinWallCandidates([w(0, 0, 3000, 0), w(3100, 140, 3100, 2500), w(2400, 100, 3700, 100, 100)], { extendMm: 0 });
    expect(r.walls.find((wall) => wall.sources[0] === 0)?.end).toEqual({ x: 3000, y: 0 });
    expect(r.open.some((o) => o.at.x === 3000 && o.at.y === 0)).toBe(true);
    expect(r.actions).toEqual([expect.objectContaining({ kind: "snap", movedMm: 40, at: { x: 3100, y: 100 } })]);
  });

  it("refuses bad input", () => {
    expect(() => joinWallCandidates([w(0, 0, 0, 0)])).toThrow("shorter than 1 mm");
    expect(() => joinWallCandidates([w(0, 0, Number.NaN, 0)])).toThrow("finite");
    expect(() => joinWallCandidates([w(0, 0, 100, 0, -5)])).toThrow("thickness");
    expect(() => joinWallCandidates([], { snapMm: -1 })).toThrow("snapMm");
    expect(() => joinWallCandidates([], { angleDeg: 60 })).toThrow("angleDeg");
    expect(() => joinWallCandidates(Array.from({ length: 501 }, (_, i) => w(0, i * 1000, 1000, i * 1000)))).toThrow("at most 500");
  });
});
