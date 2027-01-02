import { tracePlanGrid, type Command, type PlanGridTrace } from "@permitzip/bim-kernel";

/**
 * G-961: plan grid to walls (#5282, first slice). A made-up colour-coded plan, one character per 200 mm cell, traced
 * the way `building.tracePlanGrid` traces it: the walls with their class, thickness, ends and openings, and the L, T
 * and X junctions between them. The grid is the one in the `plan-grid-walls` example; `showcase-plan-grid.test.ts`
 * fails when they disagree. Nothing is placed: the sheet shows what the trace proposes.
 *
 * The class set is the one generative structural layout work exchanges plans in (He, Wang and Zhang, arXiv:2311.04052;
 * github.com/hzlbbfrog/Generative-BIM at 166c01a). The trace is written fresh from the paper.
 */
const SHEET = "sheet-g961-plan-grid-walls";
const WALLS = "view-g961-plan-grid-walls";
const JUNCTIONS = "view-g961-plan-grid-junctions";
export const PLAN_GRID_SHOWCASE_SHEET = SHEET;
export const PLAN_GRID_SHOWCASE_VIEWS = { walls: WALLS, junctions: JUNCTIONS } as const;
export const PLAN_GRID_SHOWCASE_CELL_MM = 200;

/** S shear wall, I infill wall, W window, D door, . empty; top row first. The same rows as the plan-grid-walls example. */
export const PLAN_GRID_SHOWCASE_ROWS: readonly string[] = [
  "SIIIWWWWWIIIIISIIIIIWWWWWIIIIS",
  "S.............S..............S",
  "S.............S..............S",
  "S.............D..............S",
  "S.............D..............S",
  "S.............D..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "IIIIIIIIIIIIIIIIIIIIDDDIIIIIII",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "S.............S..............S",
  "SIIIIIIIIIIIIISIIIIIDDDIIIIIIS",
];

const CODE: Record<string, number> = { ".": 0, I: 1, S: 2, W: 3, D: 4 };

/** The trace of the Showcase grid, its bottom-left corner at the model's origin. */
export function showcasePlanGridTrace(): PlanGridTrace {
  const rows = PLAN_GRID_SHOWCASE_ROWS;
  return tracePlanGrid({
    width: rows[0]?.length ?? 0, height: rows.length, cells: rows.flatMap((r) => [...r].map((ch) => CODE[ch] ?? 0)),
    cellMm: PLAN_GRID_SHOWCASE_CELL_MM, originMm: { x: 0, y: 0 },
  });
}

const m = (mm: number) => (mm / 1000).toFixed(3);
const END: Record<string, string> = { free: "Last cell's edge", junction: "Junction", meets_wall: "Side of a wall", class_change: "Class changes" };

export function showcasePlanGridWallRows(trace: PlanGridTrace = showcasePlanGridTrace()): Record<string, string>[] {
  return trace.walls.map((w) => ({
    id: w.id,
    cls: w.wallClass === "shear" ? "Shear" : "Infill",
    from: `${m(w.start.x)}, ${m(w.start.y)}`,
    to: `${m(w.end.x)}, ${m(w.end.y)}`,
    length: String(w.lengthMm),
    thickness: `${w.thicknessMm} (${w.thicknessCells} cell${w.thicknessCells === 1 ? "" : "s"})`,
    ends: w.ends.map((e) => END[e]).join(" / "),
    openings: w.openings.map((o) => `${o.kind === "door" ? "Door" : "Window"} ${o.widthMm} wide at ${o.alongMm}`).join("; ") || "None",
  }));
}

export function showcasePlanGridJunctionRows(trace: PlanGridTrace = showcasePlanGridTrace()): Record<string, string>[] {
  return trace.junctions.map((j, i) => ({ no: String(i + 1), kind: j.kind, at: `${m(j.at.x)}, ${m(j.at.y)}`, walls: j.walls.join(", ") }));
}

const WALL_COLUMNS = [
  { key: "id", label: "WALL" },
  { key: "cls", label: "CLASS" },
  { key: "from", label: "FROM (X, Y M)" },
  { key: "to", label: "TO (X, Y M)" },
  { key: "length", label: "LENGTH (MM)" },
  { key: "thickness", label: "THICKNESS (MM)" },
  { key: "ends", label: "ENDS (START / END)" },
  { key: "openings", label: "OPENINGS (MM FROM START)" },
];

const JUNCTION_COLUMNS = [
  { key: "no", label: "NO." },
  { key: "kind", label: "KIND" },
  { key: "at", label: "AT (X, Y M)" },
  { key: "walls", label: "WALLS" },
];

function table(viewId: string, name: string, columns: readonly { key: string; label: string }[], rows: Record<string, string>[], footerNotes: string[]): Command {
  return {
    type: "create_view", viewId, name, viewType: "schedule",
    props: {
      discipline: "structure",
      scheduleV2: {
        name,
        source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
        columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
        filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
        presentation: { kind: "list" },
        display: { textSizeMm: 2.2, emptyText: "—" },
        footerNotes,
      },
    },
  };
}

/** Sheet G-961: the Showcase plan grid's traced walls and junctions, as a script reads them. */
export function showcasePlanGridSheet(): Command[] {
  const trace = showcasePlanGridTrace();
  const rows = PLAN_GRID_SHOWCASE_ROWS;
  return [
    table(WALLS, "Walls traced from the plan grid", WALL_COLUMNS, showcasePlanGridWallRows(trace), [
      `A ${rows[0]?.length ?? 0} by ${rows.length} grid of ${PLAN_GRID_SHOWCASE_CELL_MM} mm cells, its bottom-left corner at 0, 0. A run of wall cells is a wall where it is longer than the wall is thick; THICKNESS is the median count of cells across it.`,
      "Walls meet on centre lines: both end at an L corner, the stem ends on the through wall at a T, and both walls run through an X. A free end reaches the edge of its last cell.",
      `Cells in no wall: ${trace.ignoredCells}. Walls left out for their length: ${trace.droppedWalls}. The class is read from the grid and not stored on any wall.`,
    ]),
    table(JUNCTIONS, "Junctions between the traced walls", JUNCTION_COLUMNS, showcasePlanGridJunctionRows(trace), [
      "L: two walls end at a corner. T: one wall ends on another. X: two walls cross. Each point is on the centre lines of the walls that meet there.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-961", name: "PLAN GRID TO WALLS", discipline: "general", group: "General", sortOrder: 961, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g961-plan-grid", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A COLOUR-CODED PLAN GRID, TRACED BEFORE ANY WALL IS PLACED. THE PLAN IS MADE UP.", bold: true }] },
        { runs: [{ text: "Cell classes: empty, infill wall, shear wall, window, door, as generative structural layout research exchanges plans (He, Wang and Zhang, arXiv:2311.04052). Run the plan-grid-walls example to trace the same grid and place the walls, windows and doors." }] },
        { runs: [{ text: `Traced: ${trace.walls.length} walls (${trace.walls.filter((w) => w.wallClass === "shear").length} shear), ${trace.walls.reduce((n, w) => n + w.openings.length, 0)} openings, ${trace.junctions.length} junctions.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g961-plan-grid-walls", sheetId: SHEET, viewId: WALLS, center: { x: 150, y: 80 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g961-plan-grid-junctions", sheetId: SHEET, viewId: JUNCTIONS, center: { x: 150, y: 160 }, title: "none" },
  ];
}
