/** @jest-environment node */
import { buildSheetSceneFor, sceneToSvg, type ModelState } from "@permitzip/bim-kernel";
import { layoutBasisOf, layoutPointFromSite, readLayoutPoints } from "@permitzip/bim-kernel/formats";
import { createShowcaseDemoModel } from "../src/seed";
import { LAYOUT_POINTS_SHOWCASE_SHEET, LAYOUT_POINTS_SHOWCASE_TABLES, showcaseLayoutPointRows } from "../src/seed/showcase-layout-points";

let model: ModelState;
beforeAll(() => {
  model = createShowcaseDemoModel("showcase-layout-points");
}, 300_000);

const rowsOf = (viewId: string) =>
  Reflect.get(Reflect.get(Reflect.get(Reflect.get(model.elements[viewId] ?? {}, "props") ?? {}, "scheduleV2") ?? {}, "source") ?? {}, "rows") as Record<string, string>[];

describe("G-945 layout points", () => {
  it("puts G-945 in the sheet list once, with both halves of its table on it", () => {
    expect(model.elements[LAYOUT_POINTS_SHOWCASE_SHEET]).toMatchObject({ kind: "sheet", number: "G-945", title: "LAYOUT POINTS" });
    expect(Object.values(model.elements).filter((e) => e.kind === "sheet" && Reflect.get(e, "number") === "G-945")).toHaveLength(1);
    const placed = Object.values(model.elements).filter((e) => e.kind === "viewport" && Reflect.get(e, "sheetId") === LAYOUT_POINTS_SHOWCASE_SHEET).map((e) => Reflect.get(e, "viewId"));
    expect(placed).toEqual([...LAYOUT_POINTS_SHOWCASE_TABLES]);
    const svg = sceneToSvg(buildSheetSceneFor(model, LAYOUT_POINTS_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("NORTHING");
    expect(svg).toContain("EPSG:2283");
  });

  it("lists every Level 1 grid intersection and sleeve with the coordinates the point file writes", () => {
    const rows = LAYOUT_POINTS_SHOWCASE_TABLES.flatMap(rowsOf);
    expect(rows).toEqual(showcaseLayoutPointRows(model));
    const names = rows.map((r) => r.name);
    for (const n of ["A-1", "A-4", "C-1", "C-4", "wc-core-1-1", "gas-opening-w-l1-core"]) expect(names).toContain(n);
    expect(new Set(names).size).toBe(names.length);
    // The main building's corner A-1 is the project base point: site 0, 0 at the saved 102 ft NAVD88.
    expect(rows.find((r) => r.name === "A-1")).toMatchObject({ code: "grid", northing: "0.0000", easting: "0.0000", elevation: (102 * 304.8 / (1_200_000 / 3937)).toFixed(4) });
    // Each printed row reads back to its model point within 0.1 mm.
    const found = layoutBasisOf(model);
    if ("problem" in found) throw new Error(found.problem);
    expect(found.basis).toMatchObject({ crsCode: "EPSG:2283", linearUnit: "ftUS", gridScaleFactor: 0.99995 });
    const { points } = readLayoutPoints(model, { levelId: "L1", gridIntersections: true, sleeves: true });
    for (const [i, r] of rows.entries()) {
      const back = layoutPointFromSite(found.basis, { northing: Number(r.northing), easting: Number(r.easting), elevation: Number(r.elevation) });
      const p = points[i]!;
      expect(Math.hypot(back.x - p.x, back.y - p.y, back.z - p.z)).toBeLessThan(0.1);
    }
  });
});
