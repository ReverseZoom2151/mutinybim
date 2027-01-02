/** @jest-environment node */
// G-973 (#5279 slice 4): an L-shaped synthetic slab's outline, convex hull against raster outline.
import { buildSheetSceneFor, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { copyOfShowcase } from "../src/seed";
import { SCAN_OUTLINE_SHOWCASE_SHEET, showcaseScanOutlineFits, showcaseScanOutlineRows } from "../src/seed/showcase-scan-outline";

it("fits the L's floor and ceiling both ways: the hull bridges the missing quarter, the raster outline keeps it", () => {
  const fits = showcaseScanOutlineFits();
  expect(fits.convex.map((f) => f.role)).toEqual(["floor", "ceiling"]);
  expect(fits.raster.map((f) => f.role)).toEqual(["floor", "ceiling"]);
  const rows = showcaseScanOutlineRows(fits);
  expect(rows).toHaveLength(4);
  for (const row of rows.slice(0, 2)) {
    expect(row.inside).toBe("0");
    expect(Number.parseFloat(row.error!)).toBeGreaterThan(15);
  }
  for (const row of rows.slice(2)) {
    expect(row.inside).toBe("1");
    expect(row.corners).toBe("6");
    expect(Math.abs(Number.parseFloat(row.error!))).toBeLessThan(3);
  }
});

it("prints G-973 with each fitted floor in the model and the numerical comparison", () => {
  const model = copyOfShowcase("showcase-scan-outline");
  expect(model.elements[SCAN_OUTLINE_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-973" });
  expect(JSON.stringify(model.elements[SCAN_OUTLINE_SHOWCASE_SHEET])).toContain("SCAN SLAB OUTLINES");
  const fits = showcaseScanOutlineFits();
  for (const method of ["convex", "raster"] as const) {
    const slab = model.elements[`g973-floor-${method}`];
    expect(slab?.kind).toBe("slab");
    const outline = fits[method].find((f) => f.role === "floor")!.outlineMm;
    expect(slab).toMatchObject({ placement: { kind: "area", outline: outline.map(({ x, y }) => ({
      x: 1_840_000 + x + (method === "convex" ? 0 : 15_000), y: 1_415_000 + y,
    })) } });
  }
  expect(sheetProof(model, SCAN_OUTLINE_SHOWCASE_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  const svg = sceneToSvg(buildSheetSceneFor(model, SCAN_OUTLINE_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\s+/gu, " ");
  expect(svg).toMatch(/INSIDE CORNERS/u);
  expect(svg).toMatch(/MADE.UP, NOT A REAL SCAN/u);
}, 300_000);
