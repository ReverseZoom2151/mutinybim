/**
 * Trace walls from a colour-coded plan grid (issue #5282, slice 1). Pure geometry: a grid of class labels in, wall
 * candidates out, with the windows and doors on each wall and the L, T and X junctions between them. No model edits:
 * a script places the candidates it accepts through the normal preview and approval.
 *
 * The class set (empty, infill wall, shear wall, window, door) is the one used to exchange structural plans as
 * pictures in He, Wang and Zhang, "Generative AIBIM", Information Fusion 114 (2025) 102654 (arXiv:2311.04052), and in
 * its reference repository github.com/hzlbbfrog/Generative-BIM at revision 166c01a. This is a fresh method written
 * from the paper's description, not a port of that code. Where that repository grows rectangles greedily, this one
 * classifies every cell by the runs through it, so the pieces of an L, T or X share no cells, and each wall reaches
 * its last cell.
 *
 * The method:
 * 1. A row run of wall cells is part of a horizontal wall when it is longer than the median column run through its
 *    cells, that is, longer than the wall is thick. Columns likewise give vertical walls.
 * 2. A cell in both is a junction cell. Connected junction cells make a junction block. A cell in neither (a loose
 *    bump, or a blob as long as it is wide) is left out and counted.
 * 3. The cells of one direction, split where the wall class changes or the centre line steps by more than a cell,
 *    make pieces. A piece's thickness is the median number of cells across it, and its centre line the median centre.
 * 4. At a junction block, two pieces on opposite sides with the same class, thickness and centre line join into one
 *    wall that passes through. The other pieces end at the block's centre, which lies on the through wall's centre
 *    line: at an L both end there, at a T the stem does. A piece that meets the side of a crossing wall without a
 *    block ends on that wall's centre line. A free end reaches the outer edge of its last cell.
 */

/** Cell classes in code order: a grid's number cells are indexes into this list. */
export const PLAN_CELL_CLASSES = ["empty", "infill", "shear", "window", "door"] as const;
export type PlanCellClass = (typeof PLAN_CELL_CLASSES)[number];

/** The largest grid traced in one call. */
export const PLAN_GRID_MAX_CELLS = 4_194_304;

/** A grid of class codes, row-major, row 0 at the top, as a picture of the plan reads. */
export interface PlanClassGrid {
  readonly width: number;
  readonly height: number;
  /** Codes 0 to 4, indexes into `PLAN_CELL_CLASSES`. */
  readonly cells: ArrayLike<number>;
  /** Side of one square cell, mm. */
  readonly cellMm: number;
  /** Model point of the grid's bottom-left corner, mm. Model y grows up the grid. */
  readonly originMm: { readonly x: number; readonly y: number };
}

export interface PlanGridTraceOptions {
  /** Shortest wall kept, mm (default 0). A wall no longer than it is thick is always left out. */
  readonly minLengthMm?: number;
}

export interface PlanGridTracedOpening {
  readonly kind: "window" | "door";
  /** From the wall's start to the opening's centre, mm. */
  readonly alongMm: number;
  readonly widthMm: number;
  readonly centre: { readonly x: number; readonly y: number };
}

/** How one end of a traced wall was found: the edge of its last cell, a junction block, or the side of another wall. */
export type PlanGridWallEnd = "free" | "junction" | "meets_wall" | "class_change";

export interface PlanGridTracedWall {
  readonly id: string;
  readonly wallClass: "shear" | "infill";
  /** "x": runs along the model x axis; "y": along y. */
  readonly axis: "x" | "y";
  /** On the centre line, mm. An x wall runs toward +x, a y wall toward +y. */
  readonly start: { readonly x: number; readonly y: number };
  readonly end: { readonly x: number; readonly y: number };
  readonly lengthMm: number;
  readonly thicknessMm: number;
  /** Median number of cells across the wall. */
  readonly thicknessCells: number;
  readonly ends: readonly [PlanGridWallEnd, PlanGridWallEnd];
  readonly openings: readonly PlanGridTracedOpening[];
  readonly cellCount: number;
}

export interface PlanGridTracedJunction {
  /** L: two walls at a corner. T: one wall ends on another. X: two walls cross, or two end on one from both sides. inline: two classes meet end to end. */
  readonly kind: "L" | "T" | "X" | "inline";
  readonly at: { readonly x: number; readonly y: number };
  /** The walls that meet here, by id. */
  readonly walls: readonly string[];
}

export interface PlanGridRegion {
  readonly cells: number;
  /** Cell box: top row, left column, rows and columns. */
  readonly row: number;
  readonly column: number;
  readonly rows: number;
  readonly columns: number;
  readonly why: "no_direction" | "isolated_junction" | "ambiguous_opening";
}

export interface PlanGridTrace {
  readonly walls: readonly PlanGridTracedWall[];
  readonly junctions: readonly PlanGridTracedJunction[];
  /** Wall cells in no traced wall: loose bumps, blobs and walls left out for their length. */
  readonly ignoredCells: number;
  /** Walls left out: no longer than they are thick, or shorter than `minLengthMm`. */
  readonly droppedWalls: number;
  /** Regions without a traced host, including opening cells at junctions. Largest first, at most 50. */
  readonly unresolved: readonly PlanGridRegion[];
}

const EMPTY = 0, INFILL = 1, SHEAR = 2, WINDOW = 3, DOOR = 4;
const H = 1, V = 2, J = 3, N = 4;

/** The item at `i`, which the caller knows is there. */
function nth<T>(list: readonly T[], i: number): T {
  const v = list[i];
  if (v === undefined) throw new Error(`Plan grid trace: no item ${i}.`);
  return v;
}

/** Lower median, so a run half junction cells and half wall cells counts at the wall's thickness. */
function lowerMedian(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[Math.floor((values.length - 1) / 2)] ?? 0;
}

interface Piece {
  readonly id: number;
  readonly axis: "x" | "y";
  /** Along range in cell-edge units: columns for x pieces, rows for y pieces. */
  readonly a0: number;
  readonly a1: number;
  /** Centre line across, in cell-edge units (rows for x pieces, columns for y pieces). */
  readonly centre: number;
  readonly thickness: number;
  /** null: only opening cells, so any class may join it. */
  readonly material: typeof INFILL | typeof SHEAR | null;
  /** Opening kind per along index from a0: 0 none, WINDOW or DOOR. */
  readonly openingAt: readonly number[];
  /** Across range of the first and last along index, for looking past each end. */
  readonly loAcross: readonly [number, number];
  readonly hiAcross: readonly [number, number];
  readonly cells: number;
}

interface EndLink {
  /** Along coordinate of the end, cell-edge units; null while a block may still pass the wall through. */
  coord: number | null;
  kind: PlanGridWallEnd;
}

/** Trace wall candidates from a class grid. Deterministic; proposes only. */
export function tracePlanGrid(grid: PlanClassGrid, options: PlanGridTraceOptions = {}): PlanGridTrace {
  const { width: W, height: Hh, cells, cellMm: s } = grid;
  if (!Number.isInteger(W) || !Number.isInteger(Hh) || W < 1 || Hh < 1) throw new Error("A plan grid is at least 1 by 1 cells.");
  if (W * Hh > PLAN_GRID_MAX_CELLS) throw new Error(`A plan grid has at most ${PLAN_GRID_MAX_CELLS} cells; this one has ${W * Hh}.`);
  if (cells.length !== W * Hh) throw new Error(`A ${W} by ${Hh} grid has ${W * Hh} cells, not ${cells.length}.`);
  if (!(s > 0) || !Number.isFinite(s)) throw new Error("The cell size is more than 0.");
  const n = W * Hh;
  const code = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const c = cells[i] ?? NaN;
    if (!Number.isInteger(c) || c < 0 || c > DOOR) throw new Error(`Cell ${i % W},${Math.floor(i / W)} holds ${String(c)}; a class code is 0 to 4.`);
    code[i] = c;
  }

  // 1. Runs through every wall cell, both ways.
  const hLen = new Int32Array(n), vLen = new Int32Array(n);
  for (let r = 0; r < Hh; r++) {
    for (let c = 0; c < W; ) {
      if (code[r * W + c] === EMPTY) { c++; continue; }
      let e = c;
      while (e < W && code[r * W + e] !== EMPTY) e++;
      for (let k = c; k < e; k++) hLen[r * W + k] = e - c;
      c = e;
    }
  }
  for (let c = 0; c < W; c++) {
    for (let r = 0; r < Hh; ) {
      if (code[r * W + c] === EMPTY) { r++; continue; }
      let e = r;
      while (e < Hh && code[e * W + c] !== EMPTY) e++;
      for (let k = r; k < e; k++) vLen[k * W + c] = e - r;
      r = e;
    }
  }
  // 2. A run is part of a wall when it is longer than the wall is thick there.
  const hBar = new Uint8Array(n), vBar = new Uint8Array(n);
  for (let r = 0; r < Hh; r++) {
    for (let c = 0; c < W; ) {
      const i = r * W + c;
      if (code[i] === EMPTY) { c++; continue; }
      const len = hLen[i] ?? 0;
      const across: number[] = [];
      for (let k = c; k < c + len; k++) across.push(vLen[r * W + k] ?? 0);
      if (len > lowerMedian(across)) for (let k = c; k < c + len; k++) hBar[r * W + k] = 1;
      c += len;
    }
  }
  for (let c = 0; c < W; c++) {
    for (let r = 0; r < Hh; ) {
      const i = r * W + c;
      if (code[i] === EMPTY) { r++; continue; }
      const len = vLen[i] ?? 0;
      const across: number[] = [];
      for (let k = r; k < r + len; k++) across.push(hLen[k * W + c] ?? 0);
      if (len > lowerMedian(across)) for (let k = r; k < r + len; k++) vBar[k * W + c] = 1;
      r += len;
    }
  }
  const role = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (code[i] !== EMPTY) role[i] = hBar[i] && vBar[i] ? J : hBar[i] ? H : vBar[i] ? V : N;

  // Connected components (4-neighbour) of one role.
  const seen = new Uint8Array(n);
  const component = (start: number, want: number): number[] => {
    const out: number[] = [start];
    seen[start] = 1;
    for (let q = 0; q < out.length; q++) {
      const i = out[q] ?? 0, r = Math.floor(i / W), c = i % W;
      const next = [c > 0 ? i - 1 : -1, c < W - 1 ? i + 1 : -1, r > 0 ? i - W : -1, r < Hh - 1 ? i + W : -1];
      for (const j of next) if (j >= 0 && !seen[j] && role[j] === want) { seen[j] = 1; out.push(j); }
    }
    return out;
  };

  // 3. Pieces: one direction's cells, split by wall class and steps in the centre line.
  const pieceOf = new Int32Array(n).fill(-1);
  const pieces: Piece[] = [];
  const buildPieces = (want: typeof H | typeof V) => {
    const axis = want === H ? "x" : "y";
    for (let start = 0; start < n; start++) {
      if (seen[start] || role[start] !== want) continue;
      const comp = component(start, want);
      // Group by along index: columns for x, rows for y.
      const byAlong = new Map<number, number[]>();
      for (const i of comp) {
        const a = want === H ? i % W : Math.floor(i / W);
        const list = byAlong.get(a);
        if (list) list.push(i); else byAlong.set(a, [i]);
      }
      const alongs = [...byAlong.keys()].sort((x, y) => x - y);
      interface Run { a0: number; last: number; material: number | null; centreSum: number; centres: number[]; counts: number[]; openings: number[]; cells: number[]; loAcross: [number, number]; hiAcross: [number, number] }
      let cur: Run | null = null;
      const flush = () => {
        if (!cur) return;
        const id = pieces.length;
        const centres = [...cur.centres], counts = [...cur.counts];
        const centre = lowerMedian(centres), thickness = lowerMedian(counts);
        pieces.push({ id, axis, a0: cur.a0, a1: cur.last + 1, centre, thickness, material: cur.material as Piece["material"], openingAt: cur.openings, loAcross: cur.loAcross, hiAcross: cur.hiAcross, cells: cur.cells.length });
        for (const i of cur.cells) pieceOf[i] = id;
        cur = null;
      };
      for (const a of alongs) {
        const list = byAlong.get(a) ?? [];
        let lo = Infinity, hi = -Infinity, shear = 0, infill = 0, win = 0, door = 0;
        for (const i of list) {
          const x = want === H ? Math.floor(i / W) : i % W;
          lo = Math.min(lo, x); hi = Math.max(hi, x);
          const k = code[i];
          if (k === SHEAR) shear++; else if (k === INFILL) infill++; else if (k === WINDOW) win++; else if (k === DOOR) door++;
        }
        const material = shear === 0 && infill === 0 ? null : shear > infill ? SHEAR : INFILL;
        const centre = (lo + hi + 1) / 2;
        const opening = door > 0 && door >= win ? DOOR : win > 0 ? WINDOW : 0;
        if (cur) {
          const c: Run = cur;
          const mean = c.centreSum / c.centres.length;
          const breaks = a !== c.last + 1 || (material !== null && c.material !== null && material !== c.material) || Math.abs(centre - mean) > 1;
          if (breaks) flush();
        }
        if (!cur) cur = { a0: a, last: a - 1, material: null, centreSum: 0, centres: [], counts: [], openings: [], cells: [], loAcross: [lo, hi], hiAcross: [lo, hi] };
        const c: Run = cur;
        c.last = a;
        if (c.material === null) c.material = material;
        c.centreSum += centre; c.centres.push(centre); c.counts.push(list.length); c.openings.push(opening); for (const cell of list) c.cells.push(cell);
        c.hiAcross = [lo, hi];
      }
      flush();
    }
  };
  buildPieces(H);
  buildPieces(V);

  // Junction blocks.
  interface Block { id: number; r0: number; r1: number; c0: number; c1: number; cells: number; arms: { piece: number; side: "W" | "E" | "N" | "S" }[] }
  const blockOf = new Int32Array(n).fill(-1);
  const blocks: Block[] = [];
  const ambiguous: PlanGridRegion[] = [];
  for (let i = 0; i < n; i++) {
    if (seen[i] || role[i] !== J) continue;
    const comp = component(i, J);
    let r0 = Infinity, r1 = -Infinity, c0 = Infinity, c1 = -Infinity;
    for (const k of comp) {
      const r = Math.floor(k / W), c = k % W;
      r0 = Math.min(r0, r); r1 = Math.max(r1, r); c0 = Math.min(c0, c); c1 = Math.max(c1, c);
      blockOf[k] = blocks.length;
    }
    // The host of an opening crossing a junction cannot be inferred from the axis.
    const open = comp.filter((k) => code[k] === WINDOW || code[k] === DOOR);
    if (open.length) {
      let row = Hh, column = W, bottom = 0, right = 0;
      for (const k of open) {
        const r = Math.floor(k / W), c = k % W;
        row = Math.min(row, r); column = Math.min(column, c);
        bottom = Math.max(bottom, r); right = Math.max(right, c);
      }
      ambiguous.push({ cells: open.length, row, column, rows: bottom - row + 1, columns: right - column + 1, why: "ambiguous_opening" });
    }
    blocks.push({ id: blocks.length, r0, r1, c0, c1, cells: comp.length, arms: [] });
  }

  // 4. What lies past each end of each piece.
  const ends: [EndLink, EndLink][] = pieces.map(() => [{ coord: null, kind: "free" }, { coord: null, kind: "free" }]);
  const meets: { piece: number; other: number; side: 0 | 1; coord: number; at: number }[] = [];
  const classChanges: [number, number][] = [];
  const cellAt = (p: Piece, along: number, across: number): number => (p.axis === "x" ? across * W + along : along * W + across);
  const inGrid = (p: Piece, along: number) => along >= 0 && along < (p.axis === "x" ? W : Hh);
  for (const p of pieces) {
    for (const side of [0, 1] as const) {
      const along = side === 0 ? p.a0 - 1 : p.a1;
      const edge = side === 0 ? p.a0 : p.a1;
      const [lo, hi] = side === 0 ? p.loAcross : p.hiAcross;
      const link = nth(ends, p.id)[side];
      if (!inGrid(p, along)) { link.coord = edge; continue; }
      let block = -1, cross = -1, same = -1;
      for (let x = lo; x <= hi; x++) {
        const i = cellAt(p, along, x);
        const bi = blockOf[i] ?? -1;
        if (bi >= 0 && block < 0) block = bi;
        const q = pieceOf[i] ?? -1;
        if (q >= 0 && q !== p.id) {
          if (nth(pieces, q).axis !== p.axis) { if (cross < 0) cross = q; } else if (same < 0) same = q;
        }
      }
      if (block >= 0) {
        const sideName = p.axis === "x" ? (side === 0 ? "E" : "W") : (side === 0 ? "S" : "N");
        nth(blocks, block).arms.push({ piece: p.id, side: sideName });
        link.kind = "junction";
      } else if (cross >= 0) {
        link.coord = nth(pieces, cross).centre;
        link.kind = "meets_wall";
        meets.push({ piece: p.id, other: cross, side, coord: link.coord, at: p.centre });
      } else if (same >= 0) {
        link.coord = edge;
        link.kind = "class_change";
        if (side === 1) classChanges.push([p.id, same]);
      } else {
        link.coord = edge;
      }
    }
  }

  // Union of pieces joined through a block.
  const parent = pieces.map((p) => p.id);
  const find = (x: number): number => { let r = x; while (nth(parent, r) !== r) r = nth(parent, r); while (nth(parent, x) !== r) { const up = nth(parent, x); parent[x] = r; x = up; } return r; };
  const materials = pieces.map((p) => p.material);
  const join = (a: number, b: number): boolean => {
    const x = find(a), y = find(b), p = nth(pieces, a), q = nth(pieces, b);
    if (materials[x] != null && materials[y] != null && materials[x] !== materials[y]) return false;
    if (Math.abs(p.centre - q.centre) > 1 || Math.abs(p.thickness - q.thickness) > 1) return false;
    parent[y] = x;
    materials[x] = materials[x] ?? materials[y] ?? null;
    return true;
  };
  interface BlockJunction { block: Block; arms: number[]; kind: PlanGridTracedJunction["kind"] | null }
  const blockJunctions: BlockJunction[] = [];
  const isolated: Block[] = [];
  for (const b of blocks) {
    const centreCol = (b.c0 + b.c1 + 1) / 2, centreRow = (b.r0 + b.r1 + 1) / 2;
    const first = (side: string) => b.arms.find((a) => a.side === side)?.piece;
    const w = first("W"), e = first("E"), nn = first("N"), ss = first("S");
    const passed = new Set<number>();
    if (w !== undefined && e !== undefined && join(w, e)) { passed.add(w); passed.add(e); }
    if (nn !== undefined && ss !== undefined && join(nn, ss)) { passed.add(nn); passed.add(ss); }
    const armPieces = [...new Set(b.arms.map((a) => a.piece))];
    if (armPieces.length === 0) { isolated.push(b); continue; }
    for (const a of b.arms) {
      if (passed.has(a.piece)) continue;
      const p = nth(pieces, a.piece);
      // The end touching this block: the piece's high end when the block lies past a1.
      const sideIdx = p.axis === "x" ? (a.side === "W" ? 1 : 0) : (a.side === "N" ? 1 : 0);
      const link = nth(ends, p.id)[sideIdx];
      if (armPieces.length === 1) {
        // A single arm: the block is a thicker end of the same wall, so the wall reaches its far edge.
        link.coord = p.axis === "x" ? (sideIdx === 1 ? b.c1 + 1 : b.c0) : (sideIdx === 1 ? b.r1 + 1 : b.r0);
        link.kind = "free";
      } else {
        link.coord = p.axis === "x" ? centreCol : centreRow;
      }
    }
    if (armPieces.length < 2) continue;
    const sides = new Set(b.arms.map((a) => a.side));
    let kind: PlanGridTracedJunction["kind"] | null;
    if (armPieces.length >= 4) kind = "X";
    else if (armPieces.length === 3) kind = "T";
    else if ((sides.has("W") && sides.has("E")) || (sides.has("N") && sides.has("S"))) kind = passed.size === 2 ? null : "inline";
    else kind = "L";
    blockJunctions.push({ block: b, arms: armPieces, kind });
  }

  // 5. Walls: each union of pieces is one wall.
  const groups = new Map<number, Piece[]>();
  for (const p of pieces) {
    const root = find(p.id);
    const list = groups.get(root);
    if (list) list.push(p); else groups.set(root, [p]);
  }
  // Keep wall endpoints and junction coordinates on the same final axes, even
  // when opposite arms differ in thickness and the weighted centre shifts.
  const centres = new Float64Array(pieces.length);
  for (const members of groups.values()) {
    const span = members.reduce((t, p) => t + p.a1 - p.a0, 0);
    const centre = members.reduce((t, p) => t + p.centre * (p.a1 - p.a0), 0) / span;
    for (const p of members) centres[p.id] = centre;
  }
  const line = (id: number) => centres[id] ?? nth(pieces, id).centre;
  for (const m of meets) {
    m.coord = line(m.other);
    m.at = line(m.piece);
    nth(ends, m.piece)[m.side].coord = m.coord;
  }
  const anchored = blockJunctions.map(({ block, arms, kind }) => {
    const axisLine = (axis: Piece["axis"], fallback: number) => {
      const values = new Set(arms.filter((id) => nth(pieces, id).axis === axis).map(line));
      return values.size === 1 ? [...values][0] ?? fallback : fallback;
    };
    const col = axisLine("y", (block.c0 + block.c1 + 1) / 2);
    const row = axisLine("x", (block.r0 + block.r1 + 1) / 2);
    for (const { piece, side } of block.arms) {
      const end = nth(ends, piece)[side === "W" || side === "N" ? 1 : 0];
      if (end.coord !== null) end.coord = nth(pieces, piece).axis === "x" ? col : row;
    }
    return { arms, kind, row, col };
  });
  const { x: ox, y: oy } = grid.originMm;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  const colX = (u: number) => round(ox + u * s);
  const rowY = (r: number) => round(oy + (Hh - r) * s);
  interface Draft { pieces: Piece[]; wall: Omit<PlanGridTracedWall, "id">; key: [number, number, number] }
  const drafts: Draft[] = [];
  const wallOfPiece = new Map<number, Draft>();
  let dropped = 0, droppedCells = 0;
  const minLen = options.minLengthMm ?? 0;
  for (const members of groups.values()) {
    members.sort((a, b) => a.a0 - b.a0);
    const firstP = nth(members, 0), lastP = nth(members, members.length - 1);
    const axis = firstP.axis;
    const lo = nth(ends, firstP.id)[0].coord ?? firstP.a0;
    const hi = nth(ends, lastP.id)[1].coord ?? lastP.a1;
    const longest = members.reduce((m, p) => (p.a1 - p.a0 > m.a1 - m.a0 ? p : m), firstP);
    const centre = line(firstP.id);
    const thickness = longest.thickness;
    const material = members.find((p) => p.material !== null)?.material ?? INFILL;
    const cellCount = members.reduce((t, p) => t + p.cells, 0);
    const lengthMm = round((hi - lo) * s);
    const thicknessMm = round(thickness * s);
    if (!(lengthMm > thicknessMm) || lengthMm < minLen) { dropped++; droppedCells += cellCount; continue; }
    // Opening runs along the wall, in along index order across its pieces.
    const openings: PlanGridTracedOpening[] = [];
    let run: { kind: number; i0: number; i1: number } | null = null;
    const closeRun = () => {
      if (!run) return;
      const mid = (run.i0 + run.i1 + 1) / 2;
      const widthMm = round((run.i1 + 1 - run.i0) * s);
      if (axis === "x") openings.push({ kind: run.kind === DOOR ? "door" : "window", alongMm: round((mid - lo) * s), widthMm, centre: { x: colX(mid), y: rowY(centre) } });
      else openings.push({ kind: run.kind === DOOR ? "door" : "window", alongMm: round((hi - mid) * s), widthMm, centre: { x: colX(centre), y: rowY(mid) } });
      run = null;
    };
    for (const p of members) {
      p.openingAt.forEach((k, j) => {
        const idx = p.a0 + j;
        if (run && (k !== run.kind || idx !== run.i1 + 1)) closeRun();
        if (k === 0) return;
        if (!run) run = { kind: k, i0: idx, i1: idx };
        else run.i1 = idx;
      });
      closeRun();
    }
    if (axis === "y") openings.reverse();
    const e0 = nth(ends, firstP.id)[0].kind, e1 = nth(ends, lastP.id)[1].kind;
    const wall: Omit<PlanGridTracedWall, "id"> = axis === "x"
      ? { wallClass: material === SHEAR ? "shear" : "infill", axis, start: { x: colX(lo), y: rowY(centre) }, end: { x: colX(hi), y: rowY(centre) }, lengthMm, thicknessMm, thicknessCells: thickness, ends: [e0, e1], openings, cellCount }
      : { wallClass: material === SHEAR ? "shear" : "infill", axis, start: { x: colX(centre), y: rowY(hi) }, end: { x: colX(centre), y: rowY(lo) }, lengthMm, thicknessMm, thicknessCells: thickness, ends: [e1, e0], openings, cellCount };
    const draft: Draft = { pieces: members, wall, key: [axis === "x" ? 0 : 1, axis === "x" ? -wall.start.y : wall.start.x, axis === "x" ? wall.start.x : wall.start.y] };
    drafts.push(draft);
    for (const p of members) wallOfPiece.set(p.id, draft);
  }
  drafts.sort((a, b) => a.key[0] - b.key[0] || a.key[1] - b.key[1] || a.key[2] - b.key[2]);
  const idOf = new Map<Draft, string>();
  const walls: PlanGridTracedWall[] = drafts.map((d, i) => {
    const id = `w${i + 1}`;
    idOf.set(d, id);
    return { id, ...d.wall };
  });
  const wallIds = (pieceIds: readonly number[]) => {
    const out: string[] = [];
    for (const p of pieceIds) {
      const d = wallOfPiece.get(p);
      const id = d && idOf.get(d);
      if (id && !out.includes(id)) out.push(id);
    }
    return out.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  };

  // 6. Junctions.
  const junctions: PlanGridTracedJunction[] = [];
  for (const bj of anchored) {
    if (!bj.kind) continue;
    const ids = wallIds(bj.arms);
    if (ids.length < 2) continue;
    junctions.push({ kind: bj.kind, at: { x: colX(bj.col), y: rowY(bj.row) }, walls: ids });
  }
  const meetGroups = new Map<string, { pieces: number[]; other: number; axis: "x" | "y"; coord: number; at: number }>();
  for (const m of meets) {
    const p = nth(pieces, m.piece);
    const key = `${m.other}:${m.coord}:${m.at}`;
    const g = meetGroups.get(key);
    if (g) g.pieces.push(m.piece); else meetGroups.set(key, { pieces: [m.piece], other: m.other, axis: p.axis, coord: m.coord, at: m.at });
  }
  for (const g of meetGroups.values()) {
    const ids = wallIds([g.other, ...g.pieces]);
    if (ids.length < 2) continue;
    const at = g.axis === "x" ? { x: colX(g.coord), y: rowY(g.at) } : { x: colX(g.at), y: rowY(g.coord) };
    junctions.push({ kind: ids.length >= 3 ? "X" : "T", at, walls: ids });
  }
  for (const [a, b] of classChanges) {
    const ids = wallIds([a, b]);
    if (ids.length < 2) continue;
    const p = nth(pieces, a);
    const at = p.axis === "x" ? { x: colX(p.a1), y: rowY(p.centre) } : { x: colX(p.centre), y: rowY(p.a1) };
    junctions.push({ kind: "inline", at, walls: ids });
  }
  junctions.sort((a, b) => b.at.y - a.at.y || a.at.x - b.at.x);

  // 7. What was not traced.
  let noDirection = 0;
  const regions: PlanGridRegion[] = [...ambiguous];
  for (let i = 0; i < n; i++) {
    if (seen[i] || role[i] !== N) continue;
    const comp = component(i, N);
    noDirection += comp.length;
    let r0 = Infinity, r1 = -Infinity, c0 = Infinity, c1 = -Infinity;
    for (const k of comp) { const r = Math.floor(k / W), c = k % W; r0 = Math.min(r0, r); r1 = Math.max(r1, r); c0 = Math.min(c0, c); c1 = Math.max(c1, c); }
    regions.push({ cells: comp.length, row: r0, column: c0, rows: r1 - r0 + 1, columns: c1 - c0 + 1, why: "no_direction" });
  }
  for (const b of isolated) regions.push({ cells: b.cells, row: b.r0, column: b.c0, rows: b.r1 - b.r0 + 1, columns: b.c1 - b.c0 + 1, why: "isolated_junction" });
  regions.sort((a, b) => b.cells - a.cells || a.row - b.row || a.column - b.column);
  const isolatedCells = isolated.reduce((t, b) => t + b.cells, 0);
  return { walls, junctions, ignoredCells: noDirection + isolatedCells + droppedCells, droppedWalls: dropped, unresolved: regions.slice(0, 50) };
}
