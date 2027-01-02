import { PLAN_CELL_CLASSES, PLAN_GRID_MAX_CELLS, tracePlanGrid as traceGrid, type PlanCellClass } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import { z } from "zod";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";

export type { PlanCellClass };

/**
 * Colour-coded plans (issue #5282, first slice): trace wall candidates from a grid of class labels, the form
 * generative structural layout work exchanges plans in (He, Wang and Zhang, "Generative AIBIM", Information Fusion
 * 114 (2025) 102654, arXiv:2311.04052; reference repository github.com/hzlbbfrog/Generative-BIM at 166c01a). Written
 * fresh from the paper: no code is copied. The grid is class labels, not a picture: reading a PNG is a later slice.
 * It proposes only; a script places the walls it accepts with `building.wall`, through the normal preview and approval.
 */

const mm = (v: number): Measure => measure("length", v, "mm");

/** The characters `rows` uses unless a `legend` says otherwise. */
export const PLAN_GRID_LEGEND: Readonly<Record<string, PlanCellClass>> = Object.freeze({
  ".": "empty", " ": "empty", I: "infill", S: "shear", W: "window", D: "door",
});

export interface PlanGridSpec {
  /** One string per row, top row first, one character per cell, read through `legend`. Give this or `cells`. */
  readonly rows?: readonly string[];
  /** Which class each character in `rows` is. Default: `.` or space empty, `I` infill, `S` shear, `W` window, `D` door. */
  readonly legend?: Readonly<Record<string, PlanCellClass>>;
  /** Cells as class codes, row-major, top row first: 0 empty, 1 infill, 2 shear, 3 window, 4 door. Give with `width` and `height`. */
  readonly cells?: readonly number[];
  readonly width?: number;
  readonly height?: number;
  /** Side of one square cell in the model. */
  readonly cell: Measure;
  /** Model point of the grid's bottom-left corner (default 0, 0). Model y grows up the grid. */
  readonly origin?: { readonly x: Measure; readonly y: Measure };
  /** Shortest wall kept (default none). A wall no longer than it is thick is always left out. */
  readonly minLength?: Measure;
}

export interface PlanGridOpening {
  readonly kind: "window" | "door";
  /** From the wall's start to the opening's centre: `building.window` and `building.door` take it as `along`. */
  readonly along: Measure;
  readonly width: Measure;
  readonly alongMm: number;
  readonly widthMm: number;
  readonly centre: { readonly x: Measure; readonly y: Measure };
}

/** One wall `building.tracePlanGrid` proposes. `from`, `to` and `thickness` go straight into `building.wall`. */
export interface PlanGridWall {
  readonly id: string;
  /** The class its cells carry. Nothing is stored: how to mark a shear wall in the model is not settled yet. */
  readonly wallClass: "shear" | "infill";
  readonly axis: "x" | "y";
  readonly from: { readonly x: Measure; readonly y: Measure };
  readonly to: { readonly x: Measure; readonly y: Measure };
  readonly thickness: Measure;
  readonly lengthMm: number;
  readonly thicknessMm: number;
  readonly thicknessCells: number;
  /** How each end was found: the edge of its last cell (`free`), a junction, the side of another wall, or a class change. */
  readonly ends: readonly ["free" | "junction" | "meets_wall" | "class_change", "free" | "junction" | "meets_wall" | "class_change"];
  readonly openings: readonly PlanGridOpening[];
  readonly cellCount: number;
}

export interface PlanGridJunction {
  readonly kind: "L" | "T" | "X" | "inline";
  readonly at: { readonly x: Measure; readonly y: Measure };
  readonly walls: readonly string[];
}

export interface PlanGridTraceResult {
  readonly walls: readonly PlanGridWall[];
  readonly junctions: readonly PlanGridJunction[];
  readonly ignoredCells: number;
  readonly droppedWalls: number;
  readonly unresolved: readonly { readonly cells: number; readonly row: number; readonly column: number; readonly rows: number; readonly columns: number; readonly why: "no_direction" | "isolated_junction" | "ambiguous_opening" }[];
  readonly grid: { readonly width: number; readonly height: number; readonly cellMm: number };
}

const SPEC_KEYS = knownOptionKeys<PlanGridSpec>({ rows: true, legend: true, cells: true, width: true, height: true, cell: true, origin: true, minLength: true });

const cellClass = z.enum(PLAN_CELL_CLASSES);
const rowsGridSchema = z.object({
  rows: z.array(z.string()).min(1, "Give at least one row.").max(8192),
  legend: z.record(z.string().length(1, "A legend key is one character."), cellClass).optional(),
});
const codesGridSchema = z.object({
  cells: z.array(z.number().int().min(0).max(4, "A class code is 0 to 4.")).min(1),
  width: z.number().int().min(1),
  height: z.number().int().min(1),
});

function lengthMm(m: Measure | undefined, what: string): number {
  if (!m || typeof m !== "object" || m.kind !== "length") throw new ScriptRunError(`${what} is a length, such as units.mm(30).`);
  const v = measureIn(m, "mm");
  if (!Number.isFinite(v)) throw new ScriptRunError(`${what} must be a finite length.`);
  return v;
}

function issueText(error: z.ZodError): string {
  const first = error.issues[0];
  return first ? `${first.path.length ? `${first.path.join(".")}: ` : ""}${first.message}` : "it doesn't match.";
}

/** The grid as codes, checked once here where it comes in. */
function readGrid(spec: PlanGridSpec): { width: number; height: number; cells: Uint8Array } {
  const hasRows = spec.rows !== undefined, hasCells = spec.cells !== undefined;
  if (hasRows === hasCells) throw new ScriptRunError("building.tracePlanGrid takes `rows` or `cells` with `width` and `height`, not both or neither.");
  if (hasRows) {
    const parsed = rowsGridSchema.safeParse({ rows: spec.rows, legend: spec.legend });
    if (!parsed.success) throw new ScriptRunError(`building.tracePlanGrid: the grid's ${issueText(parsed.error)}`);
    const { rows, legend } = parsed.data;
    const map: Readonly<Record<string, PlanCellClass>> = legend ?? PLAN_GRID_LEGEND;
    const width = rows[0]?.length ?? 0;
    if (width < 1) throw new ScriptRunError("building.tracePlanGrid: the first row is empty.");
    if (width * rows.length > PLAN_GRID_MAX_CELLS) throw new ScriptRunError(`building.tracePlanGrid: a grid has at most ${PLAN_GRID_MAX_CELLS} cells.`);
    const cells = new Uint8Array(width * rows.length);
    rows.forEach((row, r) => {
      if (row.length !== width) throw new ScriptRunError(`building.tracePlanGrid: row ${r + 1} has ${row.length} cells; the first row has ${width}.`);
      for (let c = 0; c < width; c++) {
        const ch = row.charAt(c);
        const cls = Object.prototype.hasOwnProperty.call(map, ch) ? map[ch] : undefined;
        if (!cls) throw new ScriptRunError(`building.tracePlanGrid: row ${r + 1}, column ${c + 1} is "${ch}", which the legend doesn't name.`);
        cells[r * width + c] = PLAN_CELL_CLASSES.indexOf(cls);
      }
    });
    return { width, height: rows.length, cells };
  }
  const parsed = codesGridSchema.safeParse({ cells: spec.cells, width: spec.width, height: spec.height });
  if (!parsed.success) throw new ScriptRunError(`building.tracePlanGrid: the grid's ${issueText(parsed.error)}`);
  const { cells, width, height } = parsed.data;
  if (width * height > PLAN_GRID_MAX_CELLS) throw new ScriptRunError(`building.tracePlanGrid: a grid has at most ${PLAN_GRID_MAX_CELLS} cells.`);
  if (cells.length !== width * height) throw new ScriptRunError(`building.tracePlanGrid: a ${width} by ${height} grid has ${width * height} cells, not ${cells.length}.`);
  return { width, height, cells: Uint8Array.from(cells) };
}

/**
 * Wall candidates traced from a colour-coded plan grid: centre line, thickness from the cells across, shear or
 * infill, and the windows and doors on each wall. L, T and X junctions meet on centre lines. Proposes only.
 */
export function tracePlanGrid(_ctx: ScriptContext, spec: PlanGridSpec): PlanGridTraceResult {
  if (!spec || typeof spec !== "object") throw new ScriptRunError("building.tracePlanGrid takes a spec with the grid and its `cell` size.");
  assertKnownOptions(spec, SPEC_KEYS, "building.tracePlanGrid");
  const cellMm = lengthMm(spec.cell, "cell");
  if (!(cellMm > 0)) throw new ScriptRunError("cell is more than 0.");
  const origin = spec.origin === undefined ? { x: 0, y: 0 } : { x: lengthMm(spec.origin.x, "origin.x"), y: lengthMm(spec.origin.y, "origin.y") };
  const minLengthMm = spec.minLength === undefined ? 0 : lengthMm(spec.minLength, "minLength");
  const { width, height, cells } = readGrid(spec);
  const t = traceGrid({ width, height, cells, cellMm, originMm: origin }, { minLengthMm });
  const pt = (p: { x: number; y: number }) => ({ x: mm(p.x), y: mm(p.y) });
  return {
    walls: t.walls.map((w) => ({
      id: w.id, wallClass: w.wallClass, axis: w.axis, from: pt(w.start), to: pt(w.end), thickness: mm(w.thicknessMm),
      lengthMm: w.lengthMm, thicknessMm: w.thicknessMm, thicknessCells: w.thicknessCells, ends: w.ends, cellCount: w.cellCount,
      openings: w.openings.map((o) => ({ kind: o.kind, along: mm(o.alongMm), width: mm(o.widthMm), alongMm: o.alongMm, widthMm: o.widthMm, centre: pt(o.centre) })),
    })),
    junctions: t.junctions.map((j) => ({ kind: j.kind, at: pt(j.at), walls: j.walls })),
    ignoredCells: t.ignoredCells,
    droppedWalls: t.droppedWalls,
    unresolved: t.unresolved,
    grid: { width, height, cellMm },
  };
}
