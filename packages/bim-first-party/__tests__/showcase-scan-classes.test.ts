/** @jest-environment node */
// G-972 (#5279 slice 8): the classified synthetic room, the classes it holds, and its fits by class.
import { createHash } from "node:crypto";
import { SCAN_CLASSES_SHOWCASE_LINK, classifiedScanLas, showcaseClassifiedScanCloud } from "../src/seed";
import { showcaseScanClassFitRows, showcaseScanClassRows, showcaseScanClassesSheet } from "../src/seed/showcase-scan-classes";

it("names the classified file's bytes by its digest and marks it synthetic", () => {
  expect(`sha384:${createHash("sha384").update(classifiedScanLas()).digest("hex")}`).toBe(SCAN_CLASSES_SHOWCASE_LINK.digest);
  expect(SCAN_CLASSES_SHOWCASE_LINK.synthetic).toBe(true);
});

it("holds ground, a hedge and the building, counted in the file and the sample", () => {
  const cloud = showcaseClassifiedScanCloud();
  const rows = showcaseScanClassRows(cloud);
  expect(rows.map((r) => [r.code, r.name])).toEqual([["2", "GROUND"], ["4", "MEDIUM VEGETATION"], ["6", "BUILDING"]]);
  expect(rows.reduce((n, r) => n + Number(r.file), 0)).toBe(cloud.pointCount);
  expect(rows.reduce((n, r) => n + Number(r.sample), 0)).toBe(cloud.points.length / 3);
});

it("fits one wall fewer from building points, the ground plane alone from ground, and says why water finds nothing", () => {
  const [all, buildingOnly, ground, water] = showcaseScanClassFitRows();
  expect(all).toMatchObject({ filter: "ALL POINTS", walls: "7", planes: "0.000, 2.700", reason: "" });
  expect(buildingOnly).toMatchObject({ filter: "6 BUILDING", walls: "6", reason: "" });
  expect(ground).toMatchObject({ filter: "2 GROUND", cut: "0", walls: "0", planes: "0.000" });
  expect(ground!.reason).toMatch(/No point of those classes lies in the cut at 1\.2 m/);
  expect(water).toMatchObject({ filter: "9 WATER", cut: "0", walls: "0", planes: "None" });
  expect(water!.reason).toMatch(/holds no point of class 9 water/);
});

it("prints as sheet G-972", () => {
  const sheet = showcaseScanClassesSheet().find((c) => c.type === "create_sheet");
  expect(sheet).toMatchObject({ number: "G-972", name: "SCAN POINT CLASSES" });
});
