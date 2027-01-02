import { fitScanStoreys, readScanCloud, writeLas12, type Command, type ScanLink, type ScanStoreysFit } from "@permitzip/bim-kernel";

/**
 * G-974: storeys and slabs from a scan (#5279, slice 5). A made-up two-storey point cloud, written as a LAS file and
 * read the way a run reads it, through the same fit `building.fitStoreys` runs: the horizontal surfaces its height
 * histogram finds, the slabs they pair into, and each storey's height range, level elevation and wall base and
 * height. The example alone displays copies of the fitted slabs in a hidden study group.
 *
 * The cloud is synthetic, never a real scan: an 8 m by 6 m box with floor 1 at 0, its ceiling at 2.8 m, a 250 mm
 * slab, floor 2 at 3.05 m and its ceiling at 5.85 m, walls round each storey, every point jittered by a seeded
 * generator. The bottom and top slab thicknesses, 300 mm and 400 mm, are stated, as the person would: the scan sees
 * only the top of the one and the underside of the other. `packages/bim-script/examples/fixtures/
 * scan-two-storeys-synthetic.las` is these points written by `writeLas12`; `showcase-scan-storeys.test.ts` fails when
 * they disagree. The local tool server links it as `showcase-scan-storeys`.
 */
const SHEET = "sheet-g974-scan-to-storeys";
const SURFACES = "view-g974-scan-surfaces";
const SLABS = "view-g974-scan-slabs";
const STOREYS = "view-g974-scan-storeys";
export const SCAN_STOREYS_SHOWCASE_SHEET = SHEET;
/** The thicknesses the sheet states for the slabs the scan sees one face of, mm. */
export const SCAN_STOREYS_STATED = { bottomSlabThicknessMm: 300, topSlabThicknessMm: 400 } as const;

/** The synthetic two-storey box's points in metres. */
export function syntheticTwoStoreyPoints(): [number, number, number][] {
  let seed = 5279;
  const random = () => {
    seed = (seed + 0x6d2b79f5) >>> 0;
    let t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const noise = (sigma: number) => sigma * Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const out: [number, number, number][] = [];
  const put = (x: number, y: number, z: number) => out.push([x + noise(0.002), y + noise(0.002), z + noise(0.003)]);
  for (const z of [0, 2.8, 3.05, 5.85]) for (let x = 0.1; x < 7.95; x += 0.2) for (let y = 0.1; y < 5.95; y += 0.2) put(x, y, z);
  for (const [z0, z1] of [[0.15, 2.7], [3.2, 5.75]] as const) {
    for (let z = z0; z < z1; z += 0.15) {
      for (let x = 0; x <= 8; x += 0.1) { put(x, 0, z); put(x, 6, z); }
      for (let y = 0.1; y < 6; y += 0.1) { put(0, y, z); put(8, y, z); }
    }
  }
  return out.map(([x, y, z]) => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000, Math.round(z * 1000) / 1000]);
}

/** The synthetic two-storey box written as a LAS 1.2 file: the fixture's bytes. */
export function syntheticTwoStoreyLas(): Uint8Array {
  return writeLas12(syntheticTwoStoreyPoints(), { generator: "MutinyBIM synthetic scan" });
}

/** The fixture's file name under packages/bim-script/examples/fixtures. */
export const SCAN_STOREYS_SHOWCASE_FILE = "scan-two-storeys-synthetic.las";

/**
 * The Showcase's link to the synthetic two-storey scan: its digest, the unit and placement the person stated. Metres,
 * set down 60 m west and 100 m north of the origin, beside the room scan of G-928.
 */
export const SCAN_STOREYS_SHOWCASE_LINK: ScanLink = {
  id: "showcase-scan-storeys",
  label: "Synthetic two-storey scan (made up)",
  digest: "sha384:74c5e5a5cfa4ebe956c4be257fb2a097753273fe343152d408e23c3f3a5f54a1d790d645d045492cd63b06a8a8f34e9a",
  format: "las",
  units: "m",
  basis: { kind: "stated", translationMm: { x: -60000, y: 100000, z: 0 }, rotationDeg: 0 },
  synthetic: true,
};

/** The fit the sheet prints: the linked file read as a run reads it, then the fit `building.fitStoreys` runs. */
export function showcaseScanStoreysFit(): ScanStoreysFit {
  const cloud = readScanCloud(syntheticTwoStoreyLas(), SCAN_STOREYS_SHOWCASE_LINK);
  return fitScanStoreys(cloud.points, SCAN_STOREYS_STATED);
}

const m = (mm: number) => (mm / 1000).toFixed(3);
const FROM = { paired: "Paired (ceiling below, floor above)", stated_bottom: "Stated (bottom slab)", stated_top: "Stated (top slab)" } as const;

/** The three tables' rows. */
export function showcaseScanStoreysRows(fit: ScanStoreysFit = showcaseScanStoreysFit()): { surfaces: Record<string, string>[]; slabs: Record<string, string>[]; storeys: Record<string, string>[] } {
  const surfaces = fit.surfaces.map((s, i) => ({ no: String(i + 1), bins: `${m(s.fromMm)} to ${m(s.toMm)}`, elevation: m(s.elevationMm), points: String(s.pointCount) }));
  if (fit.status !== "fitted") return { surfaces, slabs: [], storeys: [] };
  return {
    surfaces,
    slabs: fit.slabs.map((s, i) => ({
      no: String(i + 1), bottom: m(s.bottomMm), top: m(s.topMm), thickness: String(s.thicknessMm), from: FROM[s.thicknessFrom],
      surfaces: s.surfaces.map((k) => String(k + 1)).join(", "), area: (s.areaMm2 / 1e6).toFixed(2),
    })),
    storeys: fit.storeys.map((t, i) => ({
      no: String(i + 1), level: m(t.levelElevationMm), range: `${m(t.fromMm)} to ${m(t.toMm)}`, points: String(t.pointCount),
      slabs: `${t.floorSlab + 1} to ${t.ceilingSlab + 1}`, base: m(t.wallBaseMm), height: String(t.wallHeightMm),
    })),
  };
}

const cols = (pairs: readonly (readonly [string, string])[]) => pairs.map(([key, label]) => ({ key, label }));
const SURFACE_COLUMNS = cols([["no", "SURFACE"], ["bins", "BINS (M)"], ["elevation", "MEDIAN HEIGHT (M)"], ["points", "POINTS"]]);
const SLAB_COLUMNS = cols([["no", "SLAB"], ["bottom", "BOTTOM (M)"], ["top", "TOP (M)"], ["thickness", "THICKNESS (MM)"], ["from", "THICKNESS FROM"], ["surfaces", "SURFACES"], ["area", "OUTLINE AREA (M²)"]]);
const STOREY_COLUMNS = cols([["no", "STOREY"], ["level", "LEVEL (M)"], ["range", "RANGE (M)"], ["points", "POINTS"], ["slabs", "SLABS"], ["base", "WALL BASE (M)"], ["height", "WALL HEIGHT (MM)"]]);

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

/** A real section through the proposals. Move the study in plan, not in height. */
function fittedSlabSection(fit: Extract<ScanStoreysFit, { status: "fitted" }>, hostLevelIds: readonly string[]): Command[] {
  const groupId = "group-g974-fitted-slabs";
  const ids: string[] = [];
  const translate = (p: { x: number; y: number }) => ({ x: p.x + 1_940_000, y: p.y + 1_315_000 });
  const commands: Command[] = [];
  fit.slabs.forEach((slab, i) => {
    const elementId = `g974-slab-${i + 1}`;
    ids.push(elementId);
    const outline = slab.outlineMm.map(translate);
    commands.push(
      { type: "create_element", elementId, levelId: "L1", kind: "slab", placement: { kind: "area", outline },
        size: { thicknessMm: slab.thicknessMm }, values: { mark: `G974 SLAB ${i + 1}`, "material.id": "architecture.concrete_slab" } },
      { type: "set_element_placement", elementId, placement: { kind: "area", levelId: "L1", outline, offsetMm: slab.topMm, vertical: "top" } },
    );
  });
  const points = fit.slabs.flatMap(s => s.outlineMm.map(translate));
  const left = Math.min(...points.map(p => p.x)) - 500;
  const right = Math.max(...points.map(p => p.x)) + 500;
  const y = (Math.min(...points.map(p => p.y)) + Math.max(...points.map(p => p.y))) / 2;
  commands.push(
    { type: "create_group", groupId, name: "G-974 Synthetic scan slabs", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId, ids },
    { type: "create_view", viewId: "view-g974-slab-section", viewType: "section", name: "Fitted slabs",
      crop: { min: { x: 0, y: Math.min(...fit.slabs.map(s => s.bottomMm)) - 400 }, max: { x: right - left, y: Math.max(...fit.slabs.map(s => s.topMm)) + 400 } },
      props: { scale: 125, discipline: "architecture", hiddenElementIds: [...hostLevelIds], groupDisplay: { [groupId]: "show" },
        section: { start: { x: left, y }, end: { x: right, y }, depthMm: 500, direction: 1 } } },
  );
  return commands;
}

/** Sheet G-974: the synthetic two-storey scan's surfaces, slabs and storeys, as `building.fitStoreys` reads them. */
export function showcaseScanStoreysSheet(hostLevelIds: readonly string[] = ["L1"]): Command[] {
  const fit = showcaseScanStoreysFit();
  if (fit.status !== "fitted") throw new Error(`G-974: ${fit.detail}`);
  const rows = showcaseScanStoreysRows(fit);
  const threshold = fit.histogram ? `${fit.histogram.thresholdCount} points (0.6 of the fullest ${fit.histogram.binHeightMm} mm bin)` : "none";
  return [
    ...fittedSlabSection(fit, hostLevelIds),
    table(SURFACES, "Horizontal surfaces from the height histogram", SURFACE_COLUMNS, rows.surfaces, [
      `A run of height bins holding more than ${threshold} is one surface, at the median height of its points.`,
    ]),
    table(SLABS, "Slabs paired from the surfaces", SLAB_COLUMNS, rows.slabs, [
      `The scan sees only the top of the bottom slab and the underside of the top one, so their thicknesses are stated: ${SCAN_STOREYS_STATED.bottomSlabThicknessMm} mm and ${SCAN_STOREYS_STATED.topSlabThicknessMm} mm.`,
      "A ceiling and the floor above it pair into one slab with the thickness between them. OUTLINE AREA is the convex plan outline of its points.",
    ]),
    table(STOREYS, "Storeys, levels and wall heights", STOREY_COLUMNS, rows.storeys, [
      "RANGE runs from 100 mm below the floor slab's top to 100 mm above the underside of the slab above. LEVEL is the floor slab's top.",
      "Walls stand on their floor slab, the bottom storey on the bottom slab's underside, and run up through the slab above. Review before placing levels or walls.",
    ]),
    { type: "create_sheet", sheetId: SHEET, number: "G-974", name: "SCAN TO STOREYS", discipline: "general", group: "General", sortOrder: 974, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g974-scan-to-storeys", ownerId: SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "STOREYS AND SLABS FROM A POINT CLOUD, FITTED BEFORE ANY LEVEL IS PLACED. THE CLOUD IS MADE UP, NOT A REAL SCAN.", bold: true }] },
        { runs: [{ text: "An 8 m by 6 m box, two storeys: floors at 0 and 3.05 m, ceilings at 2.8 and 5.85 m. Method adapted from Cloud2BIM (doi:10.1016/j.autcon.2025.106303)." }] },
        { runs: [{ text: "Linked as showcase-scan-storeys. Run scan-to-storeys to fit it the same way; the G-928 room scan is refused, because its walls hold as many points as its floor." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g974-slab-section", sheetId: SHEET, viewId: "view-g974-slab-section", center: { x: 273, y: 73 } },
    { type: "place_viewport", viewportId: "vp-g974-scan-surfaces", sheetId: SHEET, viewId: SURFACES, center: { x: 110, y: 70 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g974-scan-slabs", sheetId: SHEET, viewId: SLABS, center: { x: 169, y: 144 }, title: "none" },
    { type: "place_viewport", viewportId: "vp-g974-scan-storeys", sheetId: SHEET, viewId: STOREYS, center: { x: 169, y: 202 }, title: "none" },
  ];
}
