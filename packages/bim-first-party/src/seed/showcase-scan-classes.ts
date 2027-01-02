import {
  fitHorizontalPlaneCandidates,
  fitWallCandidates,
  readScanCloud,
  scanClassLabel,
  scanClassName,
  scanClassReason,
  scanCutWithClasses,
  scanPointsOfClasses,
  writeLas12,
  type Command,
  type ScanCloud,
  type ScanLink,
} from "@permitzip/bim-kernel";
import { syntheticScanPoints } from "./showcase-scan";

/**
 * G-972: point classes in a linked scan (#5279, slice 8). The G-928 room again, with what a classifier run elsewhere
 * would have written into each point's class code: the room as 6 building, the ground around it as 2 ground, and a
 * 300 mm hedge 0.8 m off the south wall as 4 medium vegetation. The cloud and its classes are made up. The sheet reads
 * the classes the file holds, then cuts and fits with and without a class filter: at 1.2 m the hedge looks like one
 * more wall until only building points are fitted, and a class the file lacks gives an empty result and its reason.
 */
const SHEET = "sheet-g972-scan-classes";
const HELD = "view-g972-scan-classes-held";
const FITS = "view-g972-scan-classes-fits";
export const SCAN_CLASSES_SHOWCASE_SHEET = SHEET;

/** The classified demo's link. Its digest is these bytes' (`showcase-scan-classes.test.ts` checks it). Not linked in the demo host. */
export const SCAN_CLASSES_SHOWCASE_LINK: ScanLink = {
  id: "showcase-scan-classes",
  label: "Synthetic room scan with point classes (made up)",
  digest: "sha384:40f1ea89f69fcbea1852f0df08c4eda16883f7dd241eee5b943cd9dfa460310f2d162489ed92b740a34bb08179704aae",
  format: "las",
  units: "m",
  basis: { kind: "stated", translationMm: { x: -60000, y: 92000, z: 0 }, rotationDeg: 0 },
  synthetic: true,
};

/** Where the cut is taken and how thick it is, mm. The same as G-928's. */
const CUT = { atMm: 1200, thicknessMm: 100 } as const;

/** The classified scene's points in metres and one class code per point. */
export function classifiedScanPoints(): { points: [number, number, number][]; classes: number[] } {
  const points: [number, number, number][] = [];
  const classes: number[] = [];
  const put = (p: [number, number, number], code: number) => { points.push(p); classes.push(code); };
  for (const p of syntheticScanPoints()) put(p, 6);
  // Ground around the room on a 250 mm grid, left out under it.
  for (let x = -1.5; x <= 7.5 + 1e-9; x += 0.25) for (let y = -2; y <= 5.5 + 1e-9; y += 0.25) {
    if (x > -0.2 && x < 6.2 && y > -0.2 && y < 4.2) continue;
    put([Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, 0], 2);
  }
  // A clipped hedge, 300 mm thick and 1.8 m high, 0.8 m south of the room: both its faces, from x 0.5 to 5.5.
  for (let z = 0.3; z <= 1.8 + 1e-9; z += 0.15) for (let x = 0.5; x <= 5.5 + 1e-9; x += 0.05) {
    for (const y of [-0.9, -1.2]) put([Math.round(x * 1000) / 1000, y, Math.round(z * 1000) / 1000], 4);
  }
  return { points, classes };
}

/** The classified scene written as a LAS 1.2 file, point format 0, with its class codes. */
export function classifiedScanLas(): Uint8Array {
  const { points, classes } = classifiedScanPoints();
  return writeLas12(points, { generator: "MutinyBIM synthetic classes", classification: classes });
}

/** The classified scan as a run would read it. */
export function showcaseClassifiedScanCloud(): ScanCloud {
  return readScanCloud(classifiedScanLas(), SCAN_CLASSES_SHOWCASE_LINK);
}

/** The classes table's rows: each code the file holds, in the file and the sample. */
export function showcaseScanClassRows(cloud: ScanCloud = showcaseClassifiedScanCloud()): Record<string, string>[] {
  return (cloud.classCounts ?? []).map((c) => ({
    code: String(c.code),
    name: scanClassName(c.code).toUpperCase(),
    file: String(c.points),
    sample: String((cloud.classes ?? []).filter((k) => k === c.code).length),
  }));
}

/** The fits table's rows: the 1.2 m cut's wall candidates and the horizontal planes, by class filter. */
export function showcaseScanClassFitRows(cloud: ScanCloud = showcaseClassifiedScanCloud()): Record<string, string>[] {
  const filters: readonly (readonly number[] | null)[] = [null, [6], [2], [9]];
  return filters.map((wanted) => {
    const cut = scanCutWithClasses(cloud, CUT.atMm, CUT.thicknessMm, wanted ?? undefined);
    const walls = fitWallCandidates(cut);
    const planes = fitHorizontalPlaneCandidates(wanted ? scanPointsOfClasses(cloud, wanted) : cloud.points);
    const reason = wanted ? scanClassReason(cloud, wanted) : null;
    return {
      filter: wanted ? wanted.map(scanClassLabel).join(", ").toUpperCase() : "ALL POINTS",
      cut: String(cut.xy.length / 2),
      walls: String(walls.length),
      planes: planes.length ? planes.map((p) => (p.elevationMm / 1000).toFixed(3)).join(", ") : "None",
      reason: reason ?? (cut.xy.length ? "" : `No point of those classes lies in the cut at ${(CUT.atMm / 1000).toFixed(1)} m.`),
    };
  });
}

const HELD_COLUMNS = [
  { key: "code", label: "CLASS" },
  { key: "name", label: "NAME (LAS SPECIFICATION)" },
  { key: "file", label: "POINTS IN FILE" },
  { key: "sample", label: "POINTS IN SAMPLE" },
];

const FIT_COLUMNS = [
  { key: "filter", label: "CLASSES FITTED" },
  { key: "cut", label: "POINTS IN 1.2 M CUT" },
  { key: "walls", label: "WALL CANDIDATES" },
  { key: "planes", label: "HORIZONTAL PLANES (M)" },
  { key: "reason", label: "WHY EMPTY" },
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

/** Sheet G-972: the classes a classified scan holds, and the same cut and fits with and without a class filter. */
export function showcaseScanClassesSheet(): Command[] {
  const cloud = showcaseClassifiedScanCloud();
  return [
    table(HELD, "Point classes the scan holds", HELD_COLUMNS, showcaseScanClassRows(cloud), [
      `Class codes as the file gives them, counted over all ${cloud.pointCount} points and in the ${cloud.points.length / 3}-point sample. MutinyBIM reads the codes and never classifies a point.`,
    ]),
    table(FITS, "Wall and floor fits by class", FIT_COLUMNS, showcaseScanClassFitRows(cloud), [
      "All points: the hedge's two faces, 300 mm apart, make one more wall candidate. Building points only: the room's six.",
      "A class the file holds none of gives no cut points and no candidates, with the reason, never an error.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-972", name: "SCAN POINT CLASSES", discipline: "general", group: "General", sortOrder: 972, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g972-scan-classes", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "A CLASSIFIED POINT CLOUD, FITTED BY CLASS. THE CLOUD AND ITS CLASSES ARE MADE UP, NOT A REAL SCAN.", bold: true }] },
        { runs: [{ text: "The G-928 room as 6 building, the ground around it as 2 ground and a hedge as 4 medium vegetation, as a classifier run elsewhere would write them. A script passes classes to building.scanSlice, building.fitWalls and building.fitHorizontalPlanes, and building.scanClasses lists them." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g972-scan-classes-held", sheetId: SHEET, viewId: HELD, center: { x: 150, y: 70 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g972-scan-classes-fits", sheetId: SHEET, viewId: FITS, center: { x: 150, y: 140 }, title: "none" },
  ];
}
