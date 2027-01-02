import { tracePlanGrid, type Command, type PlanGridTrace } from "@permitzip/bim-kernel";

/**
 * G-961: plan grid to walls (#5282, first slice). A made-up colour-coded plan, one character per 200 mm cell, traced
 * the way `building.tracePlanGrid` traces it: the walls with their class, thickness, ends and openings, and the L, T
 * and X junctions between them. The grid is the one in the `plan-grid-walls` example; `showcase-plan-grid.test.ts`
 * fails when they disagree. A model viewport shows the resulting walls and hosted openings.
 *
 * The class set is the one generative structural layout work exchanges plans in (He, Wang and Zhang, arXiv:2311.04052;
 * github.com/hzlbbfrog/Generative-BIM at 166c01a). The trace is written fresh from the paper.
 */
export const PLAN_GRID_GROUP = "group-g961-grid-trace";
const PLAN = "view-g961-plan-grid-floor";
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

/** Keep the illustrative study away from the building and out of its schedules. */
const at = (x: number, y: number) => ({ x: x - 961_000, y: y + 961_000 });
function plan(trace: PlanGridTrace): Command[] {
  const commands: Command[] = [];
  const ids: string[] = [];
  for (const w of trace.walls) {
    const hostId = `g961-${w.id}`;
    ids.push(hostId);
    commands.push({
      type: "create_element", kind: "wall", elementId: hostId, levelId: "L1", label: `${w.id} · ${w.wallClass}`,
      placement: { kind: "line", start: at(w.start.x, w.start.y), end: at(w.end.x, w.end.y) },
      size: { thicknessMm: w.thicknessMm, heightMm: 3000 },
    });
    w.openings.forEach((o, index) => {
      const elementId = `${hostId}-${o.kind}-${index + 1}`;
      ids.push(elementId);
      commands.push({
        type: "create_hosted", kind: "opening", openingType: o.kind, hostId, elementId,
        s: o.alongMm, side: 1, mark: `G961-${w.id}-${index + 1}`,
        size: { widthMm: o.widthMm, heightMm: o.kind === "door" ? 2100 : 1200 },
        ...(o.kind === "window" ? { values: { "opening.sill_mm": 900 } } : {}),
      });
    });
  }
  commands.push(
    { type: "create_group", groupId: PLAN_GRID_GROUP, name: "G-961 traced plan", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: PLAN_GRID_GROUP, ids },
    { type: "create_view", viewId: PLAN, name: "Walls traced from plan grid", viewType: "floor_plan",
      crop: { min: at(-500, -500), max: at(6500, 4500) },
      props: { level: "Level 1", discipline: "architecture", cutHeightMm: 1200, scale: 64, groupDisplay: { [PLAN_GRID_GROUP]: "show" } } },
  );
  return commands;
}

/** Sheet G-961: the Showcase plan grid's traced walls and junctions, as a script reads them. */
export function showcasePlanGridSheet(): Command[] {
  const trace = showcasePlanGridTrace();
  const rows = PLAN_GRID_SHOWCASE_ROWS;
  return [
    ...plan(trace),
    table(WALLS, "Walls traced from the plan grid", WALL_COLUMNS, showcasePlanGridWallRows(trace), [
      `A ${rows[0]?.length ?? 0} by ${rows.length} grid of ${PLAN_GRID_SHOWCASE_CELL_MM} mm cells, its bottom-left corner at 0, 0. A run of wall cells is a wall where it is longer than the wall is thick; THICKNESS is the median count of cells across it.`,
      "Walls meet on centre lines: both end at an L corner, the stem ends on the through wall at a T, and both walls run through an X. A free end reaches the edge of its last cell.",
      `Cells in no wall: ${trace.ignoredCells}. Walls left out for their length: ${trace.droppedWalls}. Wall labels record the grid class only.`,
    ]),
    table(JUNCTIONS, "Junctions between the traced walls", JUNCTION_COLUMNS, showcasePlanGridJunctionRows(trace), [
      "L: two walls end at a corner. T: one wall ends on another. X: two walls cross. Each point is on the centre lines of the walls that meet there.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-961", name: "PLAN GRID TO WALLS", discipline: "general", group: "General", sortOrder: 961, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g961-plan-grid", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "WALLS AND OPENINGS TRACED FROM A COLOUR-CODED PLAN GRID. THE PLAN IS MADE UP.", bold: true }] },
        { runs: [{ text: "Cell classes: empty, infill wall, shear wall, window, door, as generative structural layout research exchanges plans (He, Wang and Zhang, arXiv:2311.04052). The plan shows the placed walls and openings. Heights and sills are illustrative." }] },
        { runs: [{ text: `Traced: ${trace.walls.length} walls (${trace.walls.filter((w) => w.wallClass === "shear").length} shear), ${trace.walls.reduce((n, w) => n + w.openings.length, 0)} openings, ${trace.junctions.length} junctions.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g961-plan-grid-walls", sheetId: SHEET, viewId: WALLS, center: { x: 180, y: 80 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g961-plan-grid-junctions", sheetId: SHEET, viewId: JUNCTIONS, center: { x: 88, y: 166 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g961-traced-plan", sheetId: SHEET, viewId: PLAN, center: { x: 247, y: 166 }, title: "none" },
  ];
}
