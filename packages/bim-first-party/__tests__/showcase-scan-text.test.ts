/** @jest-environment node */
// G-928 (#5279): the Showcase's synthetic room linked as XYZ text in stated millimetres, beside the LAS file of it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { copyOfShowcase, SCAN_SHOWCASE_SHEET, SCAN_SHOWCASE_XYZ_FILE, SCAN_SHOWCASE_XYZ_LINK, showcaseScanCloud, showcaseScanXyzCloud, syntheticScanXyz } from "../src/seed";
import { showcaseScanFormatRows } from "../src/seed/showcase-scan-text";

const FIXTURE = resolve(__dirname, "../../bim-script/examples/fixtures", SCAN_SHOWCASE_XYZ_FILE);

it("is the text fixture byte for byte, under the digest the link names", () => {
  const fixture = new Uint8Array(readFileSync(FIXTURE));
  expect(Buffer.from(syntheticScanXyz()).equals(Buffer.from(fixture))).toBe(true);
  expect(`sha384:${createHash("sha384").update(fixture).digest("hex")}`).toBe(SCAN_SHOWCASE_XYZ_LINK.digest);
});

it("reads the text file in the stated millimetres to the same place and sample as the LAS file", () => {
  expect(SCAN_SHOWCASE_XYZ_LINK).toMatchObject({ format: "xyz", units: "mm", synthetic: true });
  const las = showcaseScanCloud();
  const xyz = showcaseScanXyzCloud();
  expect(xyz).toMatchObject({ format: "xyz", version: "text", pointFormat: null, pointCount: las.pointCount, voxelMm: las.voxelMm });
  expect(xyz.points.length).toBe(las.points.length);
  for (let axis = 0; axis < 3; axis++) {
    expect(Math.abs(xyz.boundsMm.min[axis]! - las.boundsMm.min[axis]!)).toBeLessThan(1);
    expect(Math.abs(xyz.boundsMm.max[axis]! - las.boundsMm.max[axis]!)).toBeLessThan(1);
  }
});

it("fits the same six two-face walls to both files", () => {
  const rows = showcaseScanFormatRows();
  expect(rows.map((r) => [r.file, r.format, r.units, r.walls])).toEqual([
    ["scan-room-synthetic.las", "LAS 1.2", "m", "6"],
    ["scan-room-synthetic.xyz", "XYZ", "mm", "6"],
  ]);
});

it("prints the formats table on G-928", () => {
  const model = copyOfShowcase("showcase-scan-text");
  const svg = sceneToSvg(buildSheetSceneFor(model, SCAN_SHOWCASE_SHEET, { projectName: "Showcase" }));
  const printed = svg.replace(/<[^>]+>/gu, " ");
  expect(printed).toContain("SCAN-ROOM-SYNTHETIC.XYZ");
  expect(printed).toContain("STATED UNIT");
});
