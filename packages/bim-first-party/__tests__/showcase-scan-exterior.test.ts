/** @jest-environment node */
// G-976 (#5279): the Showcase's synthetic room scan as seen from inside, its facades paired with the slab outline.
import { buildSheetSceneFor, drawingCaps, sceneToSvg } from "@permitzip/bim-kernel";
import { copyOfShowcase } from "../src/seed";
import { showcaseScanCloud } from "../src/seed/showcase-scan";
import { SCAN_EXTERIOR_SHEET, showcaseInsideScanFits, showcaseScanExteriorDeviationRows, showcaseScanExteriorFits, showcaseScanExteriorRows } from "../src/seed/showcase-scan-exterior";

it("sees the facades' inner faces only from inside, and the partition's two faces", () => {
  const before = showcaseInsideScanFits();
  expect(before.map((f) => f.faces).sort()).toEqual([1, 1, 1, 1, 2, 2]);
});

it("pairs the four facades with the outline into 200 mm exterior walls on the room's centre lines", () => {
  const before = showcaseInsideScanFits();
  const after = showcaseScanExteriorFits();
  const rows = showcaseScanExteriorRows(before, after);
  expect(rows.filter((r) => r.wall === "Exterior").map((r) => r.thickness)).toEqual(Array(4).fill("200 (stated)"));
  expect(rows.filter((r) => r.wall === "Interior").map((r) => r.seen)).toEqual(["Both faces", "Both faces"]);
  // The south and west walls' centre lines at y = 92 m and x = -60 m, as G-928 measured them from both faces.
  const ext = after.filter((f) => "exterior" in f);
  expect(ext.some((f) => Math.abs(f.start.y - 92000) < 10 && Math.abs(f.end.y - 92000) < 10)).toBe(true);
  expect(ext.some((f) => Math.abs(f.start.x + 60000) < 10 && Math.abs(f.end.x + 60000) < 10)).toBe(true);
});

it("puts the stated outer faces on the scan's outer points", () => {
  const cloud = showcaseScanCloud();
  const after = showcaseScanExteriorFits(cloud);
  const rows = showcaseScanExteriorDeviationRows(cloud, after);
  expect(rows).toHaveLength(4);
  expect(rows.every((r) => r.faces === "2")).toBe(true);
  // Every stated outer face lands on the scan's outer points: a few millimetres on average.
  expect(rows.every((r) => Number(r.mean) < 5)).toBe(true);
  expect(rows.every((r) => Number(r.p95) <= 10)).toBe(true);
  // Each wall stops short of the corners, so the other wall's end points there make RESULT beyond for all four.
  expect(rows.map((r) => r.status)).toEqual(Array(4).fill("Beyond 10 mm"));
});

it("prints on sheet G-976 with both tables", () => {
  const model = copyOfShowcase("showcase-scan-exterior");
  expect(model.elements[SCAN_EXTERIOR_SHEET]).toMatchObject({ kind: "sheet", number: "G-976" });
  const svg = sceneToSvg(buildSheetSceneFor(model, SCAN_EXTERIOR_SHEET, { projectName: "Showcase" }));
  const text = svg.replace(/<[^>]+>/gu, " ").replace(/\s+/gu, " ");
  expect(text).toMatch(/200 \(STATED\)|200 \(stated\)/u);
  expect(text).toContain("INNER FACE");
  expect(svg).toContain(drawingCaps("BEYOND 10 mm"));
  expect(text).toContain("95% (MM)");
  expect(text).toMatch(/MADE.UP, NOT A REAL SCAN/u);
}, 300_000);
