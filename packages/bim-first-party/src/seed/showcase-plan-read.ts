// SPDX-License-Identifier: Apache-2.0
import { readRegisteredPlan, type Command, type ModelState, type RegisteredPlan, type UnderlayVectorData } from "@permitzip/bim-kernel";

/**
 * A-1260: walls and rooms read from a linked vector PDF plan, with the read's report beside them (#2260).
 *
 * A synthetic four-room plan at 1/2" = 1'-0" (one PDF point is 4 in.) is linked to Level 1, away from the campus.
 * Three planted cases: the south wall's west half is broken for 8 in. with no door (gap_closed), the north wall over
 * room 104 is one line (single_face), and room 102 holds a hatched square (a note). The seed reads it with the same
 * kernel read as documents.readPlan, places only paired and gap_closed walls, and traces a room at each label whose
 * walls close. The one-line wall and the hatch stay in the report, not in the model; room 104 is reported open.
 */
export const PLAN_READ_GROUP = "group-a1260-plan-read";
export const EXCLUDE_PLAN_READ = { path: "group_id", op: "not_equals", value: PLAN_READ_GROUP } as const;

const FT = 304.8;
const UNDERLAY_ID = "a1260-plan-pdf";
const SHEET_ID = "sheet-a1260-plan-read";
const PLAN_VIEW = "view-a1260-plan-read";
const TABLE_VIEW = "view-a1260-plan-read-report";
// Grid A/1 of the drawing lands here in the model; nothing else on Level 1 is near.
const BASE = { x: -240_000, y: 600_000 };
// Grid A/1 sits 36 pt from the sheet's corner; lines are in points from there.
const O = 36;
const MM_PER_PT = 4 * 25.4;

type Seg = readonly [number, number, number, number, number];
const line = (x1: number, y1: number, x2: number, y2: number): Seg => [O + x1, O + y1, O + x2, O + y2, 0];

const WALL_LINES: readonly Seg[] = [
  line(-1, -1, 18, -1), line(20, -1, 97, -1), line(1, 1, 18, 1), line(20, 1, 47, 1), line(49, 1, 95, 1),
  line(-1, -1, -1, 73), line(1, 1, 1, 35), line(1, 37, 1, 71),
  line(97, -1, 97, 72), line(95, 1, 95, 35), line(95, 37, 95, 72),
  line(-1, 73, 48, 73), line(1, 71, 47, 71), line(48, 72, 96, 72),
  line(47, 1, 47, 35), line(49, 1, 49, 35), line(47, 37, 47, 71), line(49, 37, 49, 71),
  line(1, 35, 47, 35), line(1, 37, 47, 37), line(49, 35, 95, 35), line(49, 37, 95, 37),
];
const HATCH_LINES: readonly Seg[] = [
  line(60, 12, 72, 12), line(72, 12, 72, 24), line(72, 24, 60, 24), line(60, 24, 60, 12),
  ...[-9, -6, -3, 0, 3, 6, 9].map((c) => line(60 + Math.max(0, c), 12 + Math.max(0, -c), 60 + Math.min(12, 12 + c), 12 + Math.min(12, 12 - c))),
];
const LABELS = [["OFFICE 101", 16, 16], ["OFFICE 102", 52, 30], ["STORE 103", 16, 52], ["STORE 104", 64, 52]] as const;

const VECTORS: UnderlayVectorData = {
  layers: [{ name: "PDF", color: "#475569", visible: true }],
  segments: [...WALL_LINES, ...HATCH_LINES],
  texts: LABELS.map(([text, x, y]) => ({ x: O + x, y: O + y, text, height: 1.5, layerIndex: 0 })),
  bounds: { minX: O - 1, minY: O - 1, maxX: O + 97, maxY: O + 73 },
};

const grid = (sx: number, sy: number) => ({ sheet: { x: O + sx, y: O + sy }, modelMm: { x: BASE.x + sx * MM_PER_PT, y: BASE.y + sy * MM_PER_PT } });

/** The read the sheet shows: the same call documents.readPlan makes, on the same stored vectors. */
export function showcasePlanRead(): RegisteredPlan {
  return readRegisteredPlan(VECTORS, {
    crop: { minX: O - 6, minY: O - 6, maxX: O + 102, maxY: O + 78 },
    controls: [grid(0, 0), grid(96, 0), grid(0, 72)],
    toleranceMm: 2,
  }, "imperial");
}

const placedWall = (confidence: string) => confidence === "paired" || confidence === "gap_closed";

/** The linked plan and the walls the read accepts. */
export function showcasePlanReadSetup(): readonly Command[] {
  const read = showcasePlanRead();
  const walls = read.walls.filter((w) => placedWall(w.confidence));
  return [
    { type: "create_group", groupId: PLAN_READ_GROUP, name: "A-1260 Plan read from a vector PDF", defaultVisibility: "hide" },
    {
      type: "place_underlay", underlayId: UNDERLAY_ID, levelId: "L1",
      source: { format: "pdf", provider: "local.cad", ref: "showcase/A-1260_Four_Rooms_synthetic.pdf", page: 1, name: "A-1260_Four_Rooms_synthetic.pdf" },
      placement: { kind: "level", levelId: "L1", elevationOffsetMm: -5 },
      displayMode: "background", colorMode: "halftone", opacityPct: 60, locked: true,
      calibration: { method: "two_points", a: { x: O, y: O }, b: { x: O + 96, y: O }, distanceMm: 96 * MM_PER_PT },
      modelAt: { x: BASE.x, y: BASE.y },
      vectors: VECTORS,
    },
    ...walls.map((w): Command => ({
      type: "create_element", elementId: `a1260-wall-${w.id.toLowerCase()}`, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: w.start, end: w.end },
      size: { heightMm: Math.round(9 * FT), thicknessMm: w.thicknessMm },
    })),
    { type: "assign_elements_to_group", groupId: PLAN_READ_GROUP, ids: walls.map((w) => `a1260-wall-${w.id.toLowerCase()}`) },
  ];
}

/**
 * A room at each label whose walls close (tried on a copy, the way building.spaceInWalls refuses an open one), then the
 * sheet: the plan beside one table of every wall, room and note with its reason, its source ids and whether it was placed.
 */
export function showcasePlanReadSheet(model: ModelState, tryRun: (m: ModelState, commands: readonly Command[]) => string | null): readonly Command[] {
  const read = showcasePlanRead();
  const rooms: Command[] = [];
  const roomRows = read.labels.map((label) => {
    const [, name, number] = /^(.*?)\s*(\d+)$/.exec(label.text) ?? [label.text, label.text, ""];
    const spaceId = `a1260-room-${number}`;
    const command: Command = { type: "place_space_in_walls", levelId: "L1", spaceId, seed: label.at, number: `A1260-${number}`, name: name ?? label.text };
    const refused = tryRun(model, [...rooms, command]);
    if (!refused) rooms.push(command);
    return { item: label.text, reason: "drawing label", sources: "text", placed: refused ? "no: walls do not close" : `yes: ${spaceId}` };
  });
  const rows = [
    ...read.walls.map((w) => ({
      item: w.id,
      reason: w.confidence + (w.gapMm !== undefined ? `, ${Math.round(w.gapMm / 25.4)} in. bridged` : ""),
      sources: w.segmentIds.join(" "),
      placed: placedWall(w.confidence) ? "yes" : "no: one line",
    })),
    ...roomRows,
    ...read.notes.map((n) => ({ item: "note", reason: n.reason.startsWith("A hatch") ? "hatch, not a wall" : n.reason, sources: n.segmentIds.join(" "), placed: "no" })),
  ];
  const columns = [
    { key: "item", label: "ITEM", widthMm: 24 },
    { key: "reason", label: "REASON", widthMm: 44 },
    { key: "sources", label: "SOURCE SEGMENTS", widthMm: 70 },
    { key: "placed", label: "PLACED", widthMm: 40 },
  ];
  const at = (x: number, y: number) => ({ x: BASE.x + x, y: BASE.y + y });
  return [
    ...rooms,
    { type: "assign_elements_to_group", groupId: PLAN_READ_GROUP, ids: rooms.map((r) => (r as { spaceId: string }).spaceId) },
    {
      type: "create_view", viewId: PLAN_VIEW, name: "Walls and rooms read from a vector PDF", viewType: "floor_plan",
      crop: { min: at(-1500, -1500), max: at(96 * MM_PER_PT + 1500, 72 * MM_PER_PT + 1500) },
      props: { level: "Level 1", scale: 96, discipline: "architecture", groupDisplay: { [PLAN_READ_GROUP]: "show" } },
    },
    {
      type: "create_view", viewId: TABLE_VIEW, name: "Plan read report", viewType: "schedule",
      props: { discipline: "architecture", scheduleV2: {
        name: "PLAN READ REPORT",
        source: { kind: "static", columns, rows },
        columns: columns.map((c) => ({ kind: "field" as const, id: c.key, path: c.key, heading: c.label, widthMm: c.widthMm })),
        filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
        presentation: { kind: "list" }, display: { textSizeMm: 2.2, emptyText: "—" },
        footerNotes: ["Segments are s<index> into the linked drawing's stored linework. Run plan-read-rooms to read a plan with documents.readPlan."],
      } },
    },
    {
      type: "create_sheet", sheetId: SHEET_ID, number: "A-1260", name: "WALLS AND ROOMS READ FROM A VECTOR PDF", discipline: "architecture",
      group: "Architectural", sortOrder: 1260, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1260-plan-read", ownerId: SHEET_ID, at: { x: 22, y: 20 }, width: 380, textSize: 3,
      paragraphs: [
        { runs: [{ text: "WALLS AND ROOMS READ FROM A LINKED VECTOR PDF PLAN  /  SYNTHETIC", bold: true }] },
        { runs: [{ text: "The read places nothing. Each wall says why it was read and which drawing segments it came from." }] },
        { runs: [{ text: "Placed: paired walls, and the south wall across its 8 in. break (gap_closed). Not placed: the north wall over 104, drawn as one line (single_face), and the hatch." }] },
        { runs: [{ text: "Rooms are traced at each drawing label. Room 104 is open without its north wall, so it is reported, not forced." }] },
        { runs: [{ text: `Checked on three grid points: largest miss ${Math.max(...read.residualsMm).toFixed(2)} mm.` }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1260-plan-read", sheetId: SHEET_ID, viewId: PLAN_VIEW, center: { x: 95, y: 150 }, scale: 96, title: "none" },
    { type: "place_viewport", viewportId: "vp-a1260-plan-read-report", sheetId: SHEET_ID, viewId: TABLE_VIEW, center: { x: 300, y: 150 } },
  ];
}
