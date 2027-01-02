import { joinWallCandidates, type Command, type WallFit, type WallJoinResult } from "@permitzip/bim-kernel";
import { showcaseScanCandidates } from "./showcase-scan";

/**
 * G-969: join wall candidates (#5279, slice 6). The six candidates G-928 fits to the synthetic room scan, joined
 * before any wall is placed: the partition's two halves merged across its door, the corners snapped to L junctions
 * and the partition's ends snapped onto the outer walls as T junctions. A second table lists every merge, moved end,
 * junction and open end. Nothing is placed: the sheet shows what the join proposes.
 */
const SHEET = "sheet-g969-scan-join-walls";
const WALLS = "view-g969-joined-walls";
const REPORT = "view-g969-join-report";
export const SCAN_JOIN_SHOWCASE_SHEET = SHEET;
/** The gap the Showcase merges across: wider than the partition's 900 mm door. */
export const SCAN_JOIN_SHOWCASE_GAP_MM = 1000;

/** The Showcase's candidates, joined. */
export function showcaseScanJoin(candidates: readonly WallFit[] = showcaseScanCandidates()): WallJoinResult {
  return joinWallCandidates(candidates, { gapMm: SCAN_JOIN_SHOWCASE_GAP_MM });
}

const m = (mm: number) => (mm / 1000).toFixed(3);
const no = (i: number) => String(i + 1);

/** The joined walls' rows: each wall with the G-928 candidates it came from. */
export function showcaseScanJoinWallRows(join: WallJoinResult = showcaseScanJoin()): Record<string, string>[] {
  return join.walls.map((w, i) => ({
    no: no(i),
    from: `${m(w.start.x)}, ${m(w.start.y)}`,
    to: `${m(w.end.x)}, ${m(w.end.y)}`,
    length: String(w.lengthMm),
    thickness: w.thicknessMm === null ? "One face seen" : String(w.thicknessMm),
    sources: w.sources.map(no).join(", "),
  }));
}

/** The report's rows: merges, moved ends, junctions and open ends, in that order. */
export function showcaseScanJoinReportRows(join: WallJoinResult = showcaseScanJoin()): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  for (const a of join.actions) {
    if (a.kind === "merge") {
      rows.push({ what: "MERGED", walls: no(a.wall), detail: `Candidates ${a.sources.map(no).join(" and ")} across ${a.gapsMm.map((g) => `${g} mm`).join(", ")}`, at: "" });
    } else {
      rows.push({ what: a.kind === "snap" ? "END SNAPPED" : "END EXTENDED", walls: `${no(a.wall)} ${a.end} to ${no(a.to)}`, detail: `Moved ${a.movedMm} mm`, at: `${m(a.at.x)}, ${m(a.at.y)}` });
    }
  }
  for (const j of join.junctions) {
    rows.push({ what: `${j.kind} JUNCTION`, walls: `${no(j.walls[0])} and ${no(j.walls[1])}`, detail: j.kind === "T" ? `End of ${no(j.walls[0])} on ${no(j.walls[1])}` : "End of each", at: `${m(j.at.x)}, ${m(j.at.y)}` });
  }
  for (const e of join.open) rows.push({ what: "OPEN END", walls: `${no(e.wall)} ${e.end}`, detail: "Meets no other wall", at: `${m(e.at.x)}, ${m(e.at.y)}` });
  if (!join.open.length) rows.push({ what: "OPEN ENDS", walls: "None", detail: "Every end meets another wall", at: "" });
  return rows;
}

const WALL_COLUMNS = [
  { key: "no", label: "NO." },
  { key: "from", label: "FROM (X, Y M)" },
  { key: "to", label: "TO (X, Y M)" },
  { key: "length", label: "LENGTH (MM)" },
  { key: "thickness", label: "THICKNESS (MM)" },
  { key: "sources", label: "G-928 CANDIDATES" },
];

const REPORT_COLUMNS = [
  { key: "what", label: "JOIN" },
  { key: "walls", label: "WALLS" },
  { key: "detail", label: "DETAIL" },
  { key: "at", label: "AT (X, Y M)" },
];

function table(viewId: string, name: string, columns: readonly { key: string; label: string }[], rows: Record<string, string>[], footerNotes: string[]): Command {
  return {
    type: "create_view", viewId, name, viewType: "schedule",
    props: {
      discipline: "architecture",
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

/** Sheet G-969: the synthetic scan's wall candidates joined, as `building.joinWallCandidates` reports them. */
export function showcaseScanJoinSheet(): Command[] {
  const candidates = showcaseScanCandidates();
  const join = showcaseScanJoin(candidates);
  const t = join.options;
  return [
    table(WALLS, "Wall candidates joined before placement", WALL_COLUMNS, showcaseScanJoinWallRows(join), [
      `The ${candidates.length} candidates G-928 fits at 1.2 m, joined into ${join.walls.length} walls. Coordinates are in the model, after the stated placement.`,
      `Pieces within ${t.angleDeg}° and ${t.lateralMm} mm of one line, with the same thickness and faces seen, merge across a gap up to ${t.gapMm} mm. The default is 400 mm; this sheet passes 1 m to bridge the 900 mm door.`,
    ]),
    table(REPORT, "What the join did", REPORT_COLUMNS, showcaseScanJoinReportRows(join), [
      `An end within ${t.snapMm} mm of where its line crosses another wall's line snaps there. An end on no wall runs on up to ${t.extendMm} mm along its line to meet one. An end that meets nothing is listed open for the person to decide.`,
      "T: the first wall's end on the second, away from its ends. L: an end of each at an angle. The joined walls are a proposal: review them before placement.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-969", name: "SCAN WALLS JOINED", discipline: "general", group: "General", sortOrder: 969, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g969-scan-join", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "THE WALL CANDIDATES OF G-928, JOINED BEFORE ANY WALL IS PLACED. THE CLOUD IS MADE UP, NOT A REAL SCAN.", bold: true }] },
        { runs: [{ text: "Merge, snap and extend adapted from Cloud2BIM (Zbirovský and Nežerka, Automation in Construction 177, 2025, 106303; MIT). Run the scan-join-walls example to place them." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g969-joined-walls", sheetId: SHEET, viewId: WALLS, center: { x: 150, y: 75 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g969-join-report", sheetId: SHEET, viewId: REPORT, center: { x: 150, y: 160 }, title: "none" },
  ];
}
