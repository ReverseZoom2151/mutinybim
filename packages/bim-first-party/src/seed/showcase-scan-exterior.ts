import { exteriorWallFits, fitWallCandidates, scanCut, scanWallDeviation, type Command, type ExteriorWallFit, type ScanCloud, type WallFit } from "@permitzip/bim-kernel";
import { SCAN_SHOWCASE_CUT, showcaseScanCloud } from "./showcase-scan";

/**
 * G-976: exterior walls from a slab outline (#5279, slice 7). G-928's made-up room scan saw both faces of every wall.
 * A scanner standing in the room sees only the inner faces, so this sheet keeps the cut's points inside the slab
 * outline (and 50 mm past it), fits them, and pairs each one-face facade with the outline offset outward by a wall
 * thickness the person states, 200 mm. The walls that come out are checked against the whole scan, whose outer faces
 * the fit never used. Nothing is placed: the sheet shows what the fit proposes.
 */
const SHEET = "sheet-g976-scan-exterior-walls";
const CANDIDATES = "view-g976-scan-exterior-candidates";
const DEVIATION = "view-g976-scan-exterior-deviation";
export const SCAN_EXTERIOR_SHEET = SHEET;

/** The slab's outline the person gives, model mm: the room's inner faces, after the scan link's stated placement. */
export const SCAN_EXTERIOR_OUTLINE_MM = [
  { x: -59900, y: 92100 }, { x: -54100, y: 92100 }, { x: -54100, y: 95900 }, { x: -59900, y: 95900 },
] as const;
/** The exterior wall thickness the person states, mm. */
export const SCAN_EXTERIOR_THICKNESS_MM = 200;
/** How far past the outline a point an inside scanner could see may sit, mm. */
const INSIDE_MARGIN_MM = 50;

/** The G-928 cut with only the points inside the outline, as a scan taken from inside the room would have them. */
export function insideScanCutXy(cloud: ScanCloud = showcaseScanCloud()): number[] {
  const cut = scanCut(cloud.points, SCAN_SHOWCASE_CUT.atMm, SCAN_SHOWCASE_CUT.thicknessMm);
  const xs = SCAN_EXTERIOR_OUTLINE_MM.map((p) => p.x); const ys = SCAN_EXTERIOR_OUTLINE_MM.map((p) => p.y);
  const [x0, x1, y0, y1] = [Math.min(...xs) - INSIDE_MARGIN_MM, Math.max(...xs) + INSIDE_MARGIN_MM, Math.min(...ys) - INSIDE_MARGIN_MM, Math.max(...ys) + INSIDE_MARGIN_MM];
  const xy: number[] = [];
  for (let i = 0; i + 1 < cut.xy.length; i += 2) {
    const x = cut.xy[i] ?? Number.NaN; const y = cut.xy[i + 1] ?? Number.NaN;
    if (x >= x0 && x <= x1 && y >= y0 && y <= y1) xy.push(x, y);
  }
  return xy;
}

/** The inside cut's candidates before the outline: the facades one-face, the partition two-face. */
export function showcaseInsideScanFits(cloud: ScanCloud = showcaseScanCloud()): WallFit[] {
  return fitWallCandidates({ atMm: SCAN_SHOWCASE_CUT.atMm, thicknessMm: SCAN_SHOWCASE_CUT.thicknessMm, xy: insideScanCutXy(cloud) });
}

/** The same candidates with the one-face facades paired with the outline offset by the stated thickness. */
export function showcaseScanExteriorFits(cloud: ScanCloud = showcaseScanCloud()): (WallFit | ExteriorWallFit)[] {
  return exteriorWallFits(showcaseInsideScanFits(cloud), { outline: SCAN_EXTERIOR_OUTLINE_MM, thicknessMm: SCAN_EXTERIOR_THICKNESS_MM });
}

const m = (mm: number) => (mm / 1000).toFixed(3);

/** The candidate table's rows: each candidate before and after the outline. */
export function showcaseScanExteriorRows(before: readonly WallFit[], after: readonly (WallFit | ExteriorWallFit)[]): Record<string, string>[] {
  return after.map((c, i) => {
    const was = before[i];
    const ext = "exterior" in c ? c : null;
    return {
      no: String(i + 1),
      from: `${m(c.start.x)}, ${m(c.start.y)}`,
      to: `${m(c.end.x)}, ${m(c.end.y)}`,
      length: String(c.lengthMm),
      seen: was?.faces === 2 ? "Both faces" : "Inner face",
      thickness: c.thicknessMm === null ? "None" : ext ? `${c.thicknessMm} (stated)` : `${c.thicknessMm} (measured)`,
      wall: ext ? "Exterior" : c.faces === 2 ? "Interior" : "One face only",
      offset: ext ? ext.outlineOffsetMm.toFixed(1) : "",
      confidence: c.confidence.toFixed(2),
    };
  });
}

/** Each exterior wall as if placed full height, against the whole scan: its outer faces included. */
export function showcaseScanExteriorDeviationRows(cloud: ScanCloud, walls: readonly (WallFit | ExteriorWallFit)[], toleranceMm = 10): Record<string, string>[] {
  const placed = walls.flatMap((c, i) => ("exterior" in c ? [{ id: String(i + 1), start: c.start, end: c.end, thicknessMm: c.thicknessMm, baseMm: 0, topMm: 2700 }] : []));
  return scanWallDeviation(cloud.points, placed, toleranceMm).map((d) => ({
    no: d.wallId,
    faces: String(d.facesSeen),
    points: String(d.pointCount),
    mean: d.meanMm === null ? "" : d.meanMm.toFixed(1),
    p95: d.p95Mm === null ? "" : d.p95Mm.toFixed(1),
    max: d.maxMm === null ? "" : d.maxMm.toFixed(1),
    status: d.status === "within" ? `Within ${toleranceMm} mm` : d.status === "beyond" ? `Beyond ${toleranceMm} mm` : "No points",
  }));
}

const CANDIDATE_COLUMNS = [
  { key: "no", label: "NO." },
  { key: "from", label: "FROM (X, Y M)" },
  { key: "to", label: "TO (X, Y M)" },
  { key: "length", label: "LENGTH (MM)" },
  { key: "seen", label: "SCAN SAW" },
  { key: "thickness", label: "THICKNESS (MM)" },
  { key: "wall", label: "WALL" },
  { key: "offset", label: "FACE OFF OUTLINE (MM)" },
  { key: "confidence", label: "CONFIDENCE" },
];

const DEVIATION_COLUMNS = [
  { key: "no", label: "CANDIDATE" },
  { key: "faces", label: "FACES WITH POINTS" },
  { key: "points", label: "SCAN POINTS" },
  { key: "mean", label: "MEAN (MM)" },
  { key: "p95", label: "95% (MM)" },
  { key: "max", label: "MAX (MM)" },
  { key: "status", label: "RESULT" },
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

/** Sheet G-976: one-face facades from an inside-only cut, paired with the slab outline offset by a stated thickness. */
export function showcaseScanExteriorWallsSheet(): Command[] {
  const cloud = showcaseScanCloud();
  const before = showcaseInsideScanFits(cloud);
  const after = exteriorWallFits(before, { outline: SCAN_EXTERIOR_OUTLINE_MM, thicknessMm: SCAN_EXTERIOR_THICKNESS_MM });
  const outline = SCAN_EXTERIOR_OUTLINE_MM.map((p) => `(${m(p.x)}, ${m(p.y)})`).join(", ");
  return [
    table(CANDIDATES, "Wall candidates from inside the room, with the slab outline", CANDIDATE_COLUMNS, showcaseScanExteriorRows(before, after), [
      `G-928's 100 mm cut at 1.2 m, keeping only the points inside the slab outline and ${INSIDE_MARGIN_MM} mm past it: what a scanner standing in the room sees.`,
      `The slab outline is stated, in model metres: ${outline}. The exterior wall thickness is stated: ${SCAN_EXTERIOR_THICKNESS_MM} mm. The scan measures neither.`,
      "Each one-face candidate along an outline edge becomes a two-face exterior wall, on the outer side of the face it was seen on. A wall the scan saw both faces of keeps its measured thickness.",
      "FACE OFF OUTLINE is how far the seen face sits outside its outline edge. CONFIDENCE stays the seen face's: the outer face is stated, not seen.",
    ]),
    table(DEVIATION, "Exterior walls against the whole scan, tolerance 10 mm", DEVIATION_COLUMNS, showcaseScanExteriorDeviationRows(cloud, after), [
      "Each exterior wall as if placed from the floor to 2.7 m, against every point of the sample, the outer faces the fit never used included.",
      "A stated thickness that matches the building puts the outer face on the scan's outer points: MEAN and 95% stay within 10 mm for all four walls, the east wall that bows 12 mm at its middle too.",
      "Each wall runs the length of the inner face it was seen on, so it stops short of the corner by the other wall's thickness. The other wall's end points there are the largest distances, so RESULT, which compares the largest with the tolerance, is beyond. Joining walls at corners is a separate step.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-976", name: "SCAN EXTERIOR WALLS", discipline: "general", group: "General", sortOrder: 976, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g976-scan-exterior-walls", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "EXTERIOR WALLS FROM A SLAB OUTLINE AND A STATED THICKNESS. THE CLOUD IS MADE UP, NOT A REAL SCAN.", bold: true }] },
        { runs: [{ text: "Run scan-exterior-walls to get the same walls in a script: building.fitWalls with exterior: { outline, thickness }." }] },
        { runs: [{ text: "Method adapted from Cloud2BIM (MIT), Automation in Construction 177 (2025) 106303." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g976-scan-exterior-candidates", sheetId: SHEET, viewId: CANDIDATES, center: { x: 150, y: 80 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g976-scan-exterior-deviation", sheetId: SHEET, viewId: DEVIATION, center: { x: 150, y: 165 }, title: "none" },
  ];
}
