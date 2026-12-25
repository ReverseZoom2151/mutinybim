// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";
import { describeLayoutBasis, layoutBasisOf, layoutPointToSite, readLayoutPoints } from "@permitzip/bim-kernel/formats";

/**
 * G-945: layout points for the field crew. Every grid intersection and every wall sleeve on Level 1, named and
 * listed with its site coordinates in the model's saved survey system (EPSG:2283, US survey feet, NAVD88), read by
 * the same reader and converted by the same writer as `documents.layoutPoints` and the `layout-points-csv` export.
 * The `layout-points` example writes this table as the CSV point file a total station or layout tool loads.
 */
const SHEET = "sheet-g945-layout-points";
/** The points run down two tables side by side, the second continuing the first. */
const TABLES = ["view-g945-layout-points-1", "view-g945-layout-points-2"] as const;
export const LAYOUT_POINTS_SHOWCASE_SHEET = SHEET;
export const LAYOUT_POINTS_SHOWCASE_TABLES = TABLES;

/** Paper widths, mm: two tables of 150 mm fit the ANSI B drawing area side by side. */
const COLUMNS = [
  { key: "name", label: "POINT", widthMm: 40 },
  { key: "code", label: "CODE", widthMm: 14 },
  { key: "northing", label: "NORTHING", widthMm: 33 },
  { key: "easting", label: "EASTING", widthMm: 33 },
  { key: "elevation", label: "ELEV.", widthMm: 30 },
];

/** The table's rows, from the model as the Showcase saves it; empty without a survey basis. */
export function showcaseLayoutPointRows(model: ModelState): Record<string, string>[] {
  const found = layoutBasisOf(model);
  if ("problem" in found) return [];
  const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true, sleeves: true });
  return points.map((p) => {
    const s = layoutPointToSite(found.basis, p);
    return { name: p.name, code: p.code, northing: s.northing.toFixed(4), easting: s.easting.toFixed(4), elevation: s.elevation.toFixed(4) };
  });
}

/** Sheet G-945: Level 1 grid intersections and sleeves with their site coordinates. Run once the site and Level 1 are built. */
export function showcaseLayoutPointsSheet(model: ModelState): Command[] {
  const rows = showcaseLayoutPointRows(model);
  const found = layoutBasisOf(model);
  const basis = "basis" in found ? describeLayoutBasis(found.basis) : found.problem;
  const half = Math.ceil(rows.length / 2);
  const table = (viewId: string, part: number, slice: Record<string, string>[], footerNotes: string[]): Command => {
    const name = `Level 1 layout points in site coordinates, US survey feet (${part} of 2)`;
    return {
      type: "create_view", viewId, name, viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name,
          source: { kind: "static", columns: COLUMNS.map(({ key, label }) => ({ key, label })), rows: slice },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label, widthMm: c.widthMm })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 1.6, emptyText: "—" },
          footerNotes,
        },
      },
    };
  };
  return [
    table(TABLES[0], 1, rows.slice(0, half), [`Basis: ${basis}.`]),
    table(TABLES[1], 2, rows.slice(half), [
      "Grid points are named lettered grid first (A-3), at the level. Sleeves are the centres of plain wall openings, named by mark or id.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-945", name: "LAYOUT POINTS", discipline: "general", group: "General", sortOrder: 945, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g945-layout-points", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "LAYOUT POINTS FOR THE FIELD CREW: LEVEL 1 GRID INTERSECTIONS AND SLEEVES IN SITE COORDINATES.", bold: true }] },
        { runs: [{ text: "Each point is read from the model and turned into the saved survey system: project base point, true north, the combined grid scale factor from the base point, and the coordinate system's unit. The layout-points example writes the same points as a CSV file (name, northing, easting, elevation, code) for a total station or layout tool. A model with no saved survey basis is refused, never guessed." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g945-layout-points-1", sheetId: SHEET, viewId: TABLES[0], center: { x: 100, y: 129 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g945-layout-points-2", sheetId: SHEET, viewId: TABLES[1], center: { x: 260, y: 129 }, title: "none" },
  ];
}
