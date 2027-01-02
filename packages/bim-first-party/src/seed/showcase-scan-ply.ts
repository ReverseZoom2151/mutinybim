import { fitWallCandidates, readScanCloud, scanCut, writePly, type Command, type ScanCloud, type ScanLink } from "@permitzip/bim-kernel";
import { SCAN_SHOWCASE_CUT, SCAN_SHOWCASE_SHEET, scanTable, showcaseScanCloud, syntheticScanColors, syntheticScanPoints } from "./showcase-scan";

/**
 * G-928, PLY (#5279, slice 2): the same synthetic room as the LAS fixture, written as a binary little-endian PLY
 * point cloud (float x, y, z and uchar red, green, blue) and linked the same way. The sheet lists both files as a
 * run reads them, and how many wall candidates each gives at the sheet's cut, so a reader can see the PLY link reads
 * the same room. `packages/bim-script/examples/fixtures/scan-room-synthetic.ply` is these points written by
 * `writePly`; `showcase-scan-ply.test.ts` fails when they disagree.
 */
export const SCAN_SHOWCASE_PLY_FILE = "scan-room-synthetic.ply";
const FORMATS = "view-g928-scan-formats";
export const SCAN_SHOWCASE_PLY_VIEW = FORMATS;

/** The synthetic room written as a binary little-endian PLY file: the fixture's bytes. */
export function syntheticScanPly(): Uint8Array {
  const points = syntheticScanPoints();
  return writePly(points, { encoding: "binary_little_endian", type: "float", colorsRgb: syntheticScanColors(points), comment: "MutinyBIM synthetic scan" });
}

/** The Showcase's link to the PLY copy: stated in metres, at the same placement as the LAS link. */
export const SCAN_SHOWCASE_PLY_LINK: ScanLink = {
  id: "showcase-scan-ply",
  label: "Synthetic room scan, PLY copy (made up)",
  digest: "sha384:8cb4080dec03b95c18266b549d604aba49763cb5f28d41dc83f3473826c400ccb7db709327aa0a98845640da29594992",
  format: "ply",
  units: "m",
  basis: { kind: "stated", translationMm: { x: -60000, y: 92000, z: 0 }, rotationDeg: 0 },
  synthetic: true,
};

/** The PLY copy as a run reads it. */
export function showcaseScanPlyCloud(): ScanCloud {
  return readScanCloud(syntheticScanPly(), SCAN_SHOWCASE_PLY_LINK);
}

/** One row per linked file: what a run reads from it, and the wall candidates it gives at the sheet's cut. */
export function showcaseScanFormatRows(clouds: readonly ScanCloud[] = [showcaseScanCloud(), showcaseScanPlyCloud()]): Record<string, string>[] {
  return clouds.map((c) => ({
    link: c.linkId,
    format: c.format === "ply" ? `PLY ${c.version}, ${c.encoding === "ascii" ? "ASCII" : "BINARY LITTLE-ENDIAN"}` : `LAS ${c.version}, POINT FORMAT ${c.pointFormat}`,
    points: String(c.pointCount),
    sample: String(c.points.length / 3),
    spacing: String(c.voxelMm),
    colors: c.colorsRgb ? "RGB" : "None",
    walls: String(fitWallCandidates(scanCut(c.points, SCAN_SHOWCASE_CUT.atMm, SCAN_SHOWCASE_CUT.thicknessMm)).length),
  }));
}

const FORMAT_COLUMNS = [
  { key: "link", label: "LINK" },
  { key: "format", label: "FILE FORMAT" },
  { key: "points", label: "POINTS IN FILE" },
  { key: "sample", label: "SAMPLE POINTS" },
  { key: "spacing", label: "SPACING (MM)" },
  { key: "colors", label: "COLORS" },
  { key: "walls", label: "WALL CANDIDATES AT 1.2 M" },
];

/** The formats table on G-928. Runs after `showcaseScanToWallsSheet`, which makes the sheet. */
export function showcaseScanFormatsOnSheet(): Command[] {
  return [
    scanTable(FORMATS, "The same scan linked as LAS and as PLY", FORMAT_COLUMNS, showcaseScanFormatRows(), [
      "Both files hold the same made-up room. Each link states metres and the same placement: neither file's unit is read.",
      "The PLY copy stores each coordinate as a 32-bit float, so a few points fall in a neighbouring 20 mm cell and the samples differ by a handful of points.",
      "A PLY file is read when it is ASCII or binary little-endian and lists vertices only. A PLY mesh, one that lists faces, is refused.",
    ]),
    { type: "place_viewport", viewportId: "vp-g928-scan-formats", sheetId: SCAN_SHOWCASE_SHEET, viewId: FORMATS, center: { x: 150, y: 222 }, title: "none" },
  ];
}
