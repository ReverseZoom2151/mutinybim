/** @jest-environment node */
// G-961 (#5282): walls traced from the Showcase's made-up colour-coded plan grid, and the sheet they print on.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSheetSceneFor, sceneToSvg } from "@permitzip/bim-kernel";
import { copyOfShowcase, PLAN_GRID_SHOWCASE_ROWS, PLAN_GRID_SHOWCASE_SHEET, showcasePlanGridTrace } from "../src/seed";

it("traces the same grid as the plan-grid-walls example", () => {
  const source = readFileSync(resolve(__dirname, "../../bim-script/examples/plan-grid-walls.ts"), "utf8");
  const rows = [...source.matchAll(/^\s+"([.SIWD]+)",$/gmu)].map((m) => m[1]);
  expect(rows).toEqual(PLAN_GRID_SHOWCASE_ROWS);
});

it("finds six walls, three of them shear, and four L, four T and one X junction", () => {
  const trace = showcasePlanGridTrace();
  expect(trace.walls.map((w) => [w.wallClass, w.axis, w.lengthMm, w.thicknessMm])).toEqual([
    ["infill", "x", 5800, 200],
    ["infill", "x", 5800, 200],
    ["infill", "x", 5800, 200],
    ["shear", "y", 3800, 200],
    ["shear", "y", 3800, 200],
    ["shear", "y", 3800, 200],
  ]);
  expect(trace.junctions.map((j) => j.kind).sort()).toEqual(["L", "L", "L", "L", "T", "T", "T", "T", "X"]);
  expect(trace.walls.flatMap((w) => w.openings.map((o) => o.kind)).sort()).toEqual(["door", "door", "door", "window", "window"]);
  expect(trace.ignoredCells).toBe(0);
});

it("prints G-961 with both tables in the Showcase", () => {
  const model = copyOfShowcase("showcase-plan-grid");
  const sheet = model.elements[PLAN_GRID_SHOWCASE_SHEET];
  expect(sheet).toMatchObject({ kind: "sheet", number: "G-961" });
  const svg = sceneToSvg(buildSheetSceneFor(model, PLAN_GRID_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  expect(svg).toContain("PLAN GRID TO WALLS");
  expect(svg).toContain("JUNCTION");
  expect(svg.replace(/\s+/gu, " ")).toMatch(/THE PLAN IS MADE UP/u);
}, 300_000);
