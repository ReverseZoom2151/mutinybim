import { fitWallCandidates, readScanCloud, scanCut, writeXyzText, type Command, type ScanCloud, type ScanLink } from "@permitzip/bim-kernel";
import { SCAN_SHOWCASE_CUT, SCAN_SHOWCASE_FILE, SCAN_SHOWCASE_SHEET, scanShowcaseTable, showcaseScanCloud, syntheticScanPoints } from "./showcase-scan";

/**
 * G-928, text point clouds (#5279, slice 1): the same made-up room as the sheet's LAS file, written as an XYZ text
 * file in millimetres and linked with its unit stated. The table reads both links the way a run does and fits walls
 * to each at the sheet's cut, so a reader can see the text file gives the same sample and the same walls.
 * `packages/bim-script/examples/fixtures/scan-room-synthetic.xyz` is these rows; `showcase-scan-text.test.ts` fails
 * when they disagree.
 */
const TABLE = "view-g928-scan-formats";
/** The text fixture's file name under packages/bim-script/examples/fixtures. */
export const SCAN_SHOWCASE_XYZ_FILE = "scan-room-synthetic.xyz";

/** The synthetic room as an XYZ text file: one `x y z` row a point, whole millimetres. */
export function syntheticScanXyz(): Uint8Array {
  return writeXyzText(syntheticScanPoints(), { scale: 1000, decimals: 0 });
}

/** The Showcase's link to the text file: millimetres, stated, at the same placement as the LAS link. */
export const SCAN_SHOWCASE_XYZ_LINK: ScanLink = {
  id: "showcase-scan-xyz",
  label: "Synthetic room scan, XYZ text (made up)",
  digest: "sha384:3061116233942e36f26f9111dccabb4e8fb1baa6aa1f6204254543e32142748263f9eebd0b29b3455f065e4401f53769",
  format: "xyz",
  units: "mm",
  basis: { kind: "stated", translationMm: { x: -60000, y: 92000, z: 0 }, rotationDeg: 0 },
  synthetic: true,
};

/** The text file as a run reads it. */
export function showcaseScanXyzCloud(): ScanCloud {
  return readScanCloud(syntheticScanXyz(), SCAN_SHOWCASE_XYZ_LINK);
}

/** One row a linked file: what was stated, what was read, and what the fit proposes at the sheet's cut. */
export function showcaseScanFormatRows(clouds: readonly { readonly file: string; readonly cloud: ScanCloud }[] = [
  { file: SCAN_SHOWCASE_FILE, cloud: showcaseScanCloud() },
  { file: SCAN_SHOWCASE_XYZ_FILE, cloud: showcaseScanXyzCloud() },
]): Record<string, string>[] {
  return clouds.map(({ file, cloud }) => {
    const fits = fitWallCandidates(scanCut(cloud.points, SCAN_SHOWCASE_CUT.atMm, SCAN_SHOWCASE_CUT.thicknessMm));
    return {
      file,
      format: cloud.format === "las" ? `LAS ${cloud.version}` : cloud.format.toUpperCase(),
      units: cloud.units,
      filePoints: String(cloud.pointCount),
      samplePoints: String(cloud.points.length / 3),
      spacing: String(cloud.voxelMm),
      walls: String(fits.filter((f) => f.faces === 2).length),
    };
  });
}

const COLUMNS = [
  { key: "file", label: "LINKED FILE" },
  { key: "format", label: "FORMAT" },
  { key: "units", label: "STATED UNIT" },
  { key: "filePoints", label: "FILE POINTS" },
  { key: "samplePoints", label: "SAMPLE POINTS" },
  { key: "spacing", label: "SPACING (MM)" },
  { key: "walls", label: "TWO-FACE WALLS AT 1.2 M" },
];

/** The formats table, placed on G-928 below the deviation table. */
export function showcaseScanFormatsOnSheet(): Command[] {
  return [
    scanShowcaseTable(TABLE, "The same scan linked as LAS and as XYZ text", COLUMNS, showcaseScanFormatRows(), [
      "The text file has no unit, scale or coordinate system. The unit is the one stated when it was linked, millimetres here, never read from the file.",
      "Both files go through the same 60,000-point limit and voxel sample. A row that is not a point refuses the whole file.",
    ]),
    { type: "place_viewport", viewportId: "vp-g928-scan-formats", sheetId: SCAN_SHOWCASE_SHEET, viewId: TABLE, center: { x: 150, y: 222 }, title: "none" },
  ];
}
