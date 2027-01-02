import { fitHorizontalPlaneCandidates, type Command, type HorizontalPlaneFit } from "@permitzip/bim-kernel";

/**
 * G-973: non-convex slab outlines from a scan (#5279, slice 4). A made-up point cloud of one L-shaped floor and its
 * ceiling, fitted twice the way `building.fitHorizontalPlanes` fits it: with the convex hull (the default) and with
 * `outline: "raster"`. The hull bridges the L's missing quarter; the raster outline keeps its inside corner. Each
 * floor proposal is a model slab in a hidden study group, with the sample coordinates translated for display.
 *
 * The cloud is synthetic, never a real scan: 10 m by 10 m less its north-east 5 m by 5 m quarter (75 m²), points on
 * a 200 mm grid jittered by a seeded generator, the floor at 0 and the ceiling at 3 m, in model mm.
 */
const SHEET = "sheet-g973-scan-slab-outline";
const TABLE = "view-g973-scan-slab-outline";
export const SCAN_OUTLINE_SHOWCASE_SHEET = SHEET;
/** The L's true plan area, mm². */
export const SCAN_OUTLINE_TRUE_AREA_MM2 = 75_000_000;

/** The synthetic L-shaped floor and ceiling as flat x, y, z triples in model mm. */
export function syntheticLSlabPoints(): number[] {
  let seed = 5279;
  const random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = (sigma: number) => sigma * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const out: number[] = [];
  for (const z of [0, 3000]) {
    for (let x = 0; x <= 10_000; x += 200) {
      for (let y = 0; y <= 10_000; y += 200) {
        if (x > 5000 && y > 5000) continue;
        out.push(Math.round(x + noise(3)), Math.round(y + noise(3)), Math.round(z + noise(2)));
      }
    }
  }
  return out;
}

/** The two fits of the synthetic L: convex hull first, raster outline second. */
export function showcaseScanOutlineFits(points: readonly number[] = syntheticLSlabPoints()): { convex: HorizontalPlaneFit[]; raster: HorizontalPlaneFit[] } {
  return {
    convex: fitHorizontalPlaneCandidates(points),
    raster: fitHorizontalPlaneCandidates(points, { outline: "raster", outlineCellMm: 100, outlineClosingMm: 500 }),
  };
}

/** Corners of a counter-clockwise ring that turn inward. */
function insideCorners(ring: readonly { x: number; y: number }[]): number {
  return ring.filter((p, i) => {
    const a = ring[(i - 1 + ring.length) % ring.length];
    const b = ring[(i + 1) % ring.length];
    return !!a && !!b && (p.x - a.x) * (b.y - p.y) - (p.y - a.y) * (b.x - p.x) < 0;
  }).length;
}

const m = (mm: number) => (mm / 1000).toFixed(2);

/** The table's rows: each plane, fitted both ways. */
export function showcaseScanOutlineRows(fits = showcaseScanOutlineFits()): Record<string, string>[] {
  const rows: Record<string, string>[] = [];
  for (const [method, list] of [["Convex hull (default)", fits.convex], ["Raster (outline: \"raster\")", fits.raster]] as const) {
    for (const f of list) {
      rows.push({
        plane: `${f.role === "floor" ? "Floor" : f.role === "ceiling" ? "Ceiling" : "Horizontal"} at ${m(f.elevationMm)} m`,
        method,
        corners: String(f.outlineMm.length),
        inside: String(insideCorners(f.outlineMm)),
        area: (f.areaMm2 / 1e6).toFixed(2),
        error: `${(((f.areaMm2 - SCAN_OUTLINE_TRUE_AREA_MM2) / SCAN_OUTLINE_TRUE_AREA_MM2) * 100).toFixed(1)}%`,
        outline: f.outlineMm.map((p) => `(${m(p.x)}, ${m(p.y)})`).join(" "),
      });
    }
  }
  return rows;
}

const COLUMNS = [
  { key: "plane", label: "PLANE" },
  { key: "method", label: "OUTLINE" },
  { key: "corners", label: "CORNERS" },
  { key: "inside", label: "INSIDE CORNERS" },
  { key: "area", label: "AREA (M²)" },
  { key: "error", label: "VS 75 M²" },
  { key: "outline", label: "CORNERS (X, Y M)" },
];

/** Sheet G-973: the synthetic L-shaped slab's outline, convex hull against raster outline. */
export function showcaseScanSlabOutlineSheet(): Command[] {
  const fits = showcaseScanOutlineFits();
  const rows = showcaseScanOutlineRows(fits);
  const groupId = "group-g973-fitted-floors";
  const slabs: Command[] = [];
  const views: Command[] = [];
  const ids: string[] = [];
  for (const method of ["convex", "raster"] as const) {
    const fit = fits[method].find((f) => f.role === "floor");
    if (!fit) throw new Error(`G-973: missing ${method} floor fit`);
    const slab = `g973-floor-${method}`;
    const viewId = `view-${slab}`;
    const convex = method === "convex";
    const at = (x: number, y: number) => ({ x: 1_840_000 + x + (convex ? 0 : 15_000), y: 1_415_000 + y });
    ids.push(slab);
    slabs.push({
      type: "create_element", elementId: slab, levelId: "L1", kind: "slab", size: { thicknessMm: 200 },
      placement: { kind: "area", outline: fit.outlineMm.map(({ x, y }) => at(x, y)) },
      values: { mark: `G973 ${method}`, "material.id": "architecture.concrete_slab" },
    });
    views.push({
      type: "create_view", viewId, name: convex ? "Convex hull • floor" : "Raster outline • floor", viewType: "floor_plan",
      crop: { min: at(-800, -800), max: at(10_800, 10_800) },
      props: { level: "Level 1", scale: 100, discipline: "architecture", groupDisplay: { [groupId]: "show" } },
    }, {
      type: "place_viewport", viewportId: `vp-${slab}`, sheetId: SHEET, viewId,
      center: { x: convex ? 94 : 251, y: 178 },
    });
  }
  return [
    ...slabs,
    { type: "create_group", groupId, name: "G-973 Synthetic floor fits", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    {
      type: "create_view", viewId: TABLE, name: "Slab outlines fitted to an L-shaped scan", viewType: "schedule",
      props: {
        discipline: "architecture",
        scheduleV2: {
          name: "Slab outlines fitted to an L-shaped scan",
          source: { kind: "static", columns: COLUMNS.map((c) => ({ ...c })), rows },
          columns: COLUMNS.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [
            "The convex hull bridges the L's missing 5 m by 5 m quarter, so its area is a sixth too large. The raster outline keeps the inside corner.",
            "Raster: 100 mm cells, gaps under 500 mm closed, the largest region's boundary simplified by Douglas–Peucker, as in Cloud2BIM (doi:10.1016/j.autcon.2025.106303).",
            "VS 75 M² compares each area with the L's true area. Coordinates are in the model.",
          ],
        },
      },
    },
    { type: "create_sheet", sheetId: SHEET, number: "G-973", name: "SCAN SLAB OUTLINES", discipline: "general", group: "General", sortOrder: 973, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g973-scan-slab-outline", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "AN L-SHAPED SLAB FITTED FROM A POINT CLOUD, TWO WAYS. THE CLOUD IS MADE UP, NOT A REAL SCAN.", bold: true }] },
        { runs: [{ text: "building.fitHorizontalPlanes draws the convex hull unless outline: \"raster\" is given. Run scan-slab-outline to fit the Showcase's linked scan the same way." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g973-scan-slab-outline", sheetId: SHEET, viewId: TABLE, center: { x: 174, y: 78 }, title: "none" },
    ...views,
  ];
}
