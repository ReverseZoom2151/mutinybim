import { tracePlanGrid, type PlanClassGrid } from "../src/survey/plan-grid-trace";

/** Rows of characters, top row first: . empty, I infill, S shear, W window, D door. */
const CODES: Record<string, number> = { ".": 0, I: 1, S: 2, W: 3, D: 4 };
function grid(rows: readonly string[], cellMm = 100, originMm = { x: 0, y: 0 }): PlanClassGrid {
  const width = rows[0]!.length;
  const cells = rows.flatMap((r) => [...r].map((ch) => CODES[ch]!));
  return { width, height: rows.length, cells, cellMm, originMm };
}

/** A blank canvas to paint rectangles of one class on. */
function canvas(width: number, height: number) {
  const rows = Array.from({ length: height }, () => Array<string>(width).fill("."));
  const api = {
    fill(ch: string, col: number, row: number, cols: number, rowsN: number) {
      for (let r = row; r < row + rowsN; r++) for (let c = col; c < col + cols; c++) rows[r]![c] = ch;
      return api;
    },
    rows: () => rows.map((r) => r.join("")),
  };
  return api;
}

describe("tracePlanGrid", () => {
  it("traces a lone wall to the outer edge of both end cells, with its thickness from the cell run", () => {
    const g = canvas(12, 5).fill("S", 1, 1, 10, 3).rows();
    const t = tracePlanGrid(grid(g));
    expect(t.walls).toHaveLength(1);
    const [w] = t.walls;
    expect(w).toMatchObject({ axis: "x", wallClass: "shear", thicknessMm: 300, thicknessCells: 3, lengthMm: 1000, ends: ["free", "free"] });
    // Columns 1..10 are x 100..1100; rows 1..3 of 5 put the centre line at y = (5 - 2.5) * 100.
    expect(w!.start).toEqual({ x: 100, y: 250 });
    expect(w!.end).toEqual({ x: 1100, y: 250 });
    expect(t.junctions).toEqual([]);
    expect(t.ignoredCells).toBe(0);
  });

  it("joins a rectangle of walls at four L corners on their centre lines", () => {
    const g = canvas(20, 14).fill("I", 2, 2, 16, 2).fill("I", 2, 10, 16, 2).fill("I", 2, 2, 2, 10).fill("I", 16, 2, 2, 10).rows();
    const t = tracePlanGrid(grid(g));
    expect(t.walls).toHaveLength(4);
    expect(t.junctions.map((j) => j.kind)).toEqual(["L", "L", "L", "L"]);
    const xs = t.walls.filter((w) => w.axis === "x");
    const ys = t.walls.filter((w) => w.axis === "y");
    // Centre lines: x walls at rows 3 and 11 (y 1100 and 300), y walls at columns 3 and 17 (x 300 and 1700).
    for (const w of xs) { expect(w.start.x).toBe(300); expect(w.end.x).toBe(1700); expect(w.thicknessMm).toBe(200); }
    for (const w of ys) { expect(w.start.y).toBe(300); expect(w.end.y).toBe(1100); expect(w.thicknessMm).toBe(200); }
    expect(xs.map((w) => w.start.y).sort()).toEqual([1100, 300].sort());
    expect(ys.map((w) => w.start.x)).toEqual([300, 1700]);
    // Every corner is where two walls end.
    const corners = t.junctions.map((j) => `${j.at.x},${j.at.y}`).sort();
    expect(corners).toEqual(["1700,1100", "1700,300", "300,1100", "300,300"]);
    for (const w of t.walls) expect(w.ends).toEqual(["junction", "junction"]);
    expect(t.ignoredCells).toBe(0);
  });

  it("joins an L with one short arm at the corner, not one cell short and not overlapping", () => {
    const g = canvas(30, 12).fill("S", 0, 0, 30, 2).fill("S", 0, 0, 2, 8).rows();
    const t = tracePlanGrid(grid(g, 50));
    expect(t.walls).toHaveLength(2);
    const x = t.walls.find((w) => w.axis === "x")!;
    const y = t.walls.find((w) => w.axis === "y")!;
    // The x wall runs from the corner (column edge 1) to the far edge of column 29; the y wall from the far edge of row 7 up to the corner.
    expect(x.start).toEqual({ x: 50, y: 550 });
    expect(x.end).toEqual({ x: 1500, y: 550 });
    expect(y.start).toEqual({ x: 50, y: 200 });
    expect(y.end).toEqual({ x: 50, y: 550 });
    expect(t.junctions).toEqual([{ kind: "L", at: { x: 50, y: 550 }, walls: [x.id, y.id] }]);
  });

  it("runs the bar of a T through and ends the stem on its centre line, even with a thinner stem", () => {
    const g = canvas(24, 14).fill("I", 0, 0, 24, 3).fill("I", 10, 0, 2, 14).rows();
    const t = tracePlanGrid(grid(g));
    expect(t.walls).toHaveLength(2);
    const bar = t.walls.find((w) => w.axis === "x")!;
    const stem = t.walls.find((w) => w.axis === "y")!;
    expect(bar).toMatchObject({ start: { x: 0, y: 1250 }, end: { x: 2400, y: 1250 }, thicknessMm: 300, ends: ["free", "free"] });
    expect(stem).toMatchObject({ start: { x: 1100, y: 0 }, end: { x: 1100, y: 1250 }, thicknessMm: 200, ends: ["free", "junction"] });
    expect(t.junctions).toEqual([{ kind: "T", at: { x: 1100, y: 1250 }, walls: [bar.id, stem.id] }]);
  });

  it("runs both walls of an X through the crossing as two walls, not four pieces", () => {
    const g = canvas(20, 20).fill("S", 0, 9, 20, 2).fill("S", 9, 0, 2, 20).rows();
    const t = tracePlanGrid(grid(g));
    expect(t.walls).toHaveLength(2);
    expect(t.walls.map((w) => w.lengthMm)).toEqual([2000, 2000]);
    expect(t.junctions).toEqual([{ kind: "X", at: { x: 1000, y: 1000 }, walls: ["w1", "w2"] }]);
  });

  it("keeps a shear wall and the infill wall beyond it apart where a T meets them", () => {
    const g = canvas(24, 12).fill("S", 0, 0, 11, 2).fill("I", 11, 0, 13, 2).fill("I", 10, 0, 2, 12).rows();
    const t = tracePlanGrid(grid(g));
    const xs = t.walls.filter((w) => w.axis === "x");
    expect(xs.map((w) => w.wallClass)).toEqual(["shear", "infill"]);
    // Both end at the stem's centre line, x = 1100: nothing overlaps, nothing is short.
    expect(xs[0]!.end.x).toBe(1100);
    expect(xs[1]!.start.x).toBe(1100);
    expect(t.junctions).toHaveLength(1);
    expect(t.junctions[0]).toMatchObject({ kind: "T", at: { x: 1100, y: 1100 } });
    expect(t.junctions[0]!.walls).toHaveLength(3);
  });

  it("attaches windows and doors to their host walls with the distance from the wall's start", () => {
    const g = canvas(30, 20)
      .fill("I", 0, 0, 30, 2).fill("W", 8, 0, 6, 2) // a window 600 mm wide centred 1100 mm along
      .fill("S", 0, 0, 2, 20).fill("D", 0, 12, 2, 4) // a door in the y wall, rows 12..15
      .rows();
    const t = tracePlanGrid(grid(g));
    const x = t.walls.find((w) => w.axis === "x")!;
    const y = t.walls.find((w) => w.axis === "y")!;
    expect(x.wallClass).toBe("infill");
    expect(x.start.x).toBe(100);
    expect(x.openings).toEqual([{ kind: "window", alongMm: 1000, widthMm: 600, centre: { x: 1100, y: 1900 } }]);
    expect(y.wallClass).toBe("shear");
    // The y wall starts at the bottom (y 0): rows 12..15 are y 400..800, so the door's centre is 600 mm along.
    expect(y.start).toEqual({ x: 100, y: 0 });
    expect(y.openings).toEqual([{ kind: "door", alongMm: 600, widthMm: 400, centre: { x: 100, y: 600 } }]);
  });

  it("places the grid by its origin and cell size", () => {
    const g = canvas(10, 3).fill("I", 0, 1, 10, 1).rows();
    const t = tracePlanGrid(grid(g, 30, { x: 5000, y: -2000 }));
    expect(t.walls[0]).toMatchObject({ start: { x: 5000, y: -1955 }, end: { x: 5300, y: -1955 }, thicknessMm: 30 });
  });

  it("takes the median thickness across a ragged edge and leaves a loose bump out", () => {
    const g = canvas(20, 6).fill("I", 0, 2, 20, 2).fill("I", 7, 1, 1, 1).rows();
    const t = tracePlanGrid(grid(g));
    expect(t.walls).toHaveLength(1);
    expect(t.walls[0]).toMatchObject({ thicknessCells: 2, lengthMm: 2000 });
    expect(t.ignoredCells).toBe(1);
    expect(t.unresolved).toEqual([{ cells: 1, row: 1, column: 7, rows: 1, columns: 1, why: "no_direction" }]);
  });

  it("leaves out square blobs as long as they are wide, and counts them", () => {
    const g = canvas(12, 12).fill("S", 1, 1, 3, 3).fill("I", 6, 6, 2, 2).rows();
    const t = tracePlanGrid(grid(g));
    expect(t.walls).toEqual([]);
    expect(t.ignoredCells).toBe(13);
    expect(t.unresolved.map((r) => r.cells)).toEqual([9, 4]);
  });

  it("honours a shortest length", () => {
    const g = canvas(12, 8).fill("I", 0, 0, 12, 1).fill("I", 0, 5, 4, 1).rows();
    expect(tracePlanGrid(grid(g), { minLengthMm: 500 }).walls).toHaveLength(1);
    expect(tracePlanGrid(grid(g), { minLengthMm: 500 }).droppedWalls).toBe(1);
  });

  it("refuses a grid whose cells don't match its size or hold an unknown code", () => {
    expect(() => tracePlanGrid({ width: 2, height: 2, cells: [0, 0, 0], cellMm: 10, originMm: { x: 0, y: 0 } })).toThrow(/4 cells, not 3/);
    expect(() => tracePlanGrid({ width: 2, height: 1, cells: [0, 7], cellMm: 10, originMm: { x: 0, y: 0 } })).toThrow(/class code is 0 to 4/);
    expect(() => tracePlanGrid({ width: 1, height: 1, cells: [1], cellMm: 0, originMm: { x: 0, y: 0 } })).toThrow(/more than 0/);
  });

  it("never throws on random grids, and no cell is in two walls", () => {
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let k = 0; k < 60; k++) {
      const w = 1 + Math.floor(rand() * 30), h = 1 + Math.floor(rand() * 30);
      const cells = Array.from({ length: w * h }, () => (rand() < 0.5 ? 0 : Math.floor(rand() * 5)));
      const t = tracePlanGrid({ width: w, height: h, cells, cellMm: 10, originMm: { x: 0, y: 0 } });
      const solid = cells.filter((c) => c !== 0).length;
      const traced = t.walls.reduce((s, x) => s + x.cellCount, 0);
      expect(traced + t.ignoredCells).toBeLessThanOrEqual(solid);
      for (const wall of t.walls) expect(wall.lengthMm).toBeGreaterThan(wall.thicknessMm);
    }
  });
});

it("does not let an opening-only span merge dissimilar walls", () => {
  const g = canvas(30, 10).fill("S", 0, 0, 10, 1).fill("I", 10, 0, 20, 1)
    .fill("W", 11, 0, 8, 1).fill("I", 10, 1, 1, 9).fill("I", 19, 1, 1, 9);
  const horizontal = tracePlanGrid(grid(g.rows())).walls.filter((w) => w.axis === "x");
  expect(horizontal.map((w) => w.wallClass)).toEqual(["shear", "infill"]);
  expect(horizontal.flatMap((w) => w.openings)).toHaveLength(1);
});

it("terminates the stem on the weighted through wall", () => {
  const g = canvas(20, 12).fill("I", 0, 0, 11, 2).fill("I", 11, 1, 9, 1).fill("I", 9, 2, 2, 10);
  const t = tracePlanGrid(grid(g.rows()));
  expect(t.junctions).toMatchObject([{ kind: "T", at: { x: 1000, y: 1075 } }]);
  expect(t.walls.find((w) => w.axis === "x")?.start.y).toBe(1075);
  expect(t.walls.find((w) => w.axis === "y")?.end.y).toBe(1075);
});

it.each(["D", "W"])("reports an ambiguous %s on a junction without choosing a host", (symbol) => {
  const t = tracePlanGrid(grid([`II${symbol}II`, "..I..", "..I..", "..I..", "..I.."]));
  expect(t.unresolved).toEqual([{ cells: 1, row: 0, column: 2, rows: 1, columns: 1, why: "ambiguous_opening" }]);
  expect(t.walls.flatMap((w) => w.openings)).toEqual([]);
});
