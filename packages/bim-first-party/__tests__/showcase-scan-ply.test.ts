/** @jest-environment node */
// G-928 (#5279, slice 2): the Showcase's synthetic room scan as a binary PLY link, its fixture file, and the formats table.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { copyOfShowcase, SCAN_SHOWCASE_PLY_FILE, SCAN_SHOWCASE_PLY_LINK, SCAN_SHOWCASE_SHEET, showcaseScanCloud, showcaseScanPlyCloud, syntheticScanPly } from "../src/seed";
import { SCAN_SHOWCASE_PLY_VIEW, showcaseScanFormatRows } from "../src/seed/showcase-scan-ply";

const FIXTURE = resolve(__dirname, "../../bim-script/examples/fixtures", SCAN_SHOWCASE_PLY_FILE);

it("is the fixture file byte for byte, under the digest the link names", () => {
  const fixture = new Uint8Array(readFileSync(FIXTURE));
  expect(Buffer.from(syntheticScanPly()).equals(Buffer.from(fixture))).toBe(true);
  expect(`sha384:${createHash("sha384").update(fixture).digest("hex")}`).toBe(SCAN_SHOWCASE_PLY_LINK.digest);
});

it("reads the same room as the LAS link, with the same stated placement and colours", () => {
  const las = showcaseScanCloud();
  const ply = showcaseScanPlyCloud();
  expect(ply).toMatchObject({ format: "ply", version: "1.0", encoding: "binary_little_endian", pointFormat: null, pointCount: las.pointCount, units: "m", synthetic: true, voxelMm: las.voxelMm });
  expect(SCAN_SHOWCASE_PLY_LINK.basis).toEqual({ kind: "stated", translationMm: { x: -60000, y: 92000, z: 0 }, rotationDeg: 0 });
  // Float coordinates move a few points across a 20 mm cell edge, never the box.
  expect(Math.abs(ply.points.length - las.points.length) / 3).toBeLessThan(10);
  for (const side of ["min", "max"] as const) ply.boundsMm[side].forEach((v, a) => expect(Math.abs(v - las.boundsMm[side][a]!)).toBeLessThanOrEqual(0.1));
  const triples = (c: readonly number[]) => new Set(c.flatMap((_, i) => (i % 3 ? [] : [c.slice(i, i + 3).join(",")])));
  expect(triples(ply.colorsRgb!)).toEqual(triples(las.colorsRgb!));
  expect(triples(ply.colorsRgb!).size).toBe(3);
});

it("gives the same six wall candidates from either file", () => {
  expect(showcaseScanFormatRows().map((r) => [r.link, r.format, r.points, r.colors, r.walls])).toEqual([
    ["showcase-scan", "LAS 1.2, POINT FORMAT 2", "16915", "RGB", "6"],
    ["showcase-scan-ply", "PLY 1.0, BINARY LITTLE-ENDIAN", "16915", "RGB", "6"],
  ]);
});

it("prints the formats table on G-928", () => {
  const model = copyOfShowcase("showcase-scan-ply");
  expect(model.elements[SCAN_SHOWCASE_PLY_VIEW]).toMatchObject({ kind: "view" });
  const svg = sceneToSvg(buildSheetSceneFor(model, SCAN_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\s+/gu, " ");
  expect(svg).toContain("BINARY LITTLE-ENDIAN");
  expect(svg).toContain("SHOWCASE-SCAN-PLY");
  expect(svg).toMatch(/PLY MESH, ONE THAT LISTS FACES, IS REFUSED/iu);
}, 300_000);
