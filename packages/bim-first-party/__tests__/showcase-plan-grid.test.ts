/** @jest-environment node */
// G-961 (#5282): walls traced from the Showcase's made-up colour-coded plan grid, and the sheet they print on.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSheetSceneFor, commandSchema, executeCommand, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { PLAN_GRID_GROUP } from "../src/seed/showcase-plan-grid";
import { isShowcaseStudyGroup } from "../src/seed/showcase-takeoff";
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
  const study = Object.values(model.elements).filter((e) => e.groupId === PLAN_GRID_GROUP);
  const walls = study.filter((e) => e.kind === "wall");
  const openings = study.filter((e) => e.kind === "opening");
  expect(walls).toHaveLength(6);
  expect(openings.map((o) => o.openingType).sort()).toEqual(["door", "door", "door", "window", "window"]);
  expect(openings.every((o) => walls.some((w) => w.id === o.hostId))).toBe(true);
  expect(isShowcaseStudyGroup(PLAN_GRID_GROUP)).toBe(true);
  expect(model.elements["vp-g961-traced-plan"]).toMatchObject({ sheetId: PLAN_GRID_SHOWCASE_SHEET, viewId: "view-g961-plan-grid-floor" });
  const metric = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
  if (!metric.ok) throw new Error(metric.error.message);
  for (const m of [model, metric.model]) expect(sheetProof(m, PLAN_GRID_SHOWCASE_SHEET).findings).toEqual([]);
  const sheet = model.elements[PLAN_GRID_SHOWCASE_SHEET];
  expect(sheet).toMatchObject({ kind: "sheet", number: "G-961" });
  const svg = sceneToSvg(buildSheetSceneFor(model, PLAN_GRID_SHOWCASE_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  expect(svg).toContain("PLAN GRID TO WALLS");
  expect(svg).toContain("JUNCTION");
  expect(svg.replace(/\s+/gu, " ")).toMatch(/THE PLAN IS MADE UP/u);
}, 300_000);
