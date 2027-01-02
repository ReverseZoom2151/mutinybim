/**
 * @jest-environment node
 *
 * Live chart-view sources for Plumbing (#2505 PR 6):
 *  - `plumbing.hunter_curve` (ASHRAE A–D curves & modeled water system design points)
 *  - `plumbing.friction_loss` (Hazen-Williams friction curves & modeled pipe run points)
 * Both reuse the exact underlying calculators and automatically convert units on metric models.
 */
import {
  DEFAULT_SETTINGS,
  asRevision,
  chartSource,
  evaluateChart,
  type ChartDefinition,
  type ModelState,
} from "@permitzip/bim-kernel";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import {
  FRICTION_LOSS_CHART_SOURCE,
  FRICTION_LOSS_CHART_SOURCE_ID,
} from "../src/calc/plumbing/friction-chart";
import {
  HUNTER_CHART_SOURCE,
  HUNTER_CHART_SOURCE_ID,
} from "../src/calc/plumbing/hunter-chart";

function emptyModel(): ModelState {
  return {
    modelId: "empty-plumbing-charts",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("plumbing live chart-view sources (#2505 PR 6)", () => {
  it("registers plumbing.hunter_curve and plumbing.friction_loss on kernel.chart_source", () => {
    expect(chartSource(HUNTER_CHART_SOURCE_ID)?.label).toBe(HUNTER_CHART_SOURCE.label);
    expect(chartSource(FRICTION_LOSS_CHART_SOURCE_ID)?.label).toBe(FRICTION_LOSS_CHART_SOURCE.label);
    expect(HUNTER_CHART_SOURCE.choices(emptyModel()).length).toBeGreaterThanOrEqual(2);
    expect(FRICTION_LOSS_CHART_SOURCE.read(emptyModel(), { material: "nonexistent" })).toHaveProperty("refused");
    expect(FRICTION_LOSS_CHART_SOURCE.choices(emptyModel()).length).toBeGreaterThanOrEqual(4);
  });

  it("evaluates Hunter curves and modeled water system operating points in imperial and metric units", () => {
    const showcase = createShowcaseDemoModel();
    const curvesDef: ChartDefinition = {
      v: 1,
      space: "xy",
      sources: [{ id: "hunter", source: HUNTER_CHART_SOURCE_ID, params: { mode: "curves" } }],
      layers: [{ id: "l1", source: "hunter", mark: "line", fields: { x: "wsfu", y: "flow", series: "curve" } }],
    };
    const usEval = evaluateChart(showcase, curvesDef);
    expect("refused" in usEval).toBe(false);
    if ("refused" in usEval) return;
    expect(usEval.drawing.series.length).toBeGreaterThanOrEqual(4);
    expect(usEval.drawing.y.unit).toBe("gpm");

    const metricModel: ModelState = { ...showcase, settings: { ...showcase.settings, unitSystem: "metric" } };
    const siEval = evaluateChart(metricModel, curvesDef);
    expect("refused" in siEval).toBe(false);
    if (!("refused" in siEval)) {
      expect(siEval.drawing.y.unit).toBe("L/s");
    }

    const pointsRead = HUNTER_CHART_SOURCE.read(showcase, { mode: "points" });
    expect("refused" in pointsRead).toBe(false);
    if (!("refused" in pointsRead)) {
      expect(pointsRead.rowCount).toBeGreaterThanOrEqual(2);
      expect(pointsRead.elementIds?.length).toBe(pointsRead.rowCount);
    }

    // Refuses unknown curve IDs and empty modeled points cleanly
    expect("refused" in HUNTER_CHART_SOURCE.read(showcase, { curves: ["unknown_curve"] })).toBe(true);
    expect("refused" in HUNTER_CHART_SOURCE.read(emptyModel(), { mode: "points" })).toBe(true);
  });

  it("evaluates Hazen-Williams friction curves and modeled pipe operating points in imperial and metric units", () => {
    const showcase = createShowcaseDemoModel();
    const curvesDef: ChartDefinition = {
      v: 1,
      space: "xy",
      sources: [{ id: "fric", source: FRICTION_LOSS_CHART_SOURCE_ID, params: { mode: "curves", material: "copper" } }],
      layers: [{ id: "l1", source: "fric", mark: "line", fields: { x: "flow", y: "loss", series: "series" } }],
    };
    const usEval = evaluateChart(showcase, curvesDef);
    expect("refused" in usEval).toBe(false);
    if ("refused" in usEval) return;
    expect(usEval.drawing.series.length).toBeGreaterThanOrEqual(5);
    expect(usEval.drawing.x.unit).toBe("gpm");
    // Default imperial profile uses in_wc/100ft; explicit axis unit overrides to psi/100ft.
    expect(usEval.drawing.y.unit).toBe("in_wc/100ft");
    const psiEval = evaluateChart(showcase, { ...curvesDef, axes: { y: { unit: "psi/100ft" } } });
    expect("refused" in psiEval).toBe(false);
    if (!("refused" in psiEval)) {
      expect(psiEval.drawing.y.unit).toBe("psi/100ft");
    }

    const metricModel: ModelState = { ...showcase, settings: { ...showcase.settings, unitSystem: "metric" } };
    const siEval = evaluateChart(metricModel, curvesDef);
    expect("refused" in siEval).toBe(false);
    if (!("refused" in siEval)) {
      expect(siEval.drawing.x.unit).toBe("L/s");
      expect(siEval.drawing.y.unit).toBe("Pa/m");
    }

    const pointsRead = FRICTION_LOSS_CHART_SOURCE.read(showcase, { mode: "points" });
    expect("refused" in pointsRead).toBe(false);
    if (!("refused" in pointsRead)) {
      expect(pointsRead.rowCount).toBeGreaterThanOrEqual(2);
    }
    if (!("refused" in pointsRead)) {
      expect(new Set(pointsRead.elementIds).size).toBe(pointsRead.rowCount);
      expect(pointsRead.elementIds?.every(id => id && showcase.elements[id]?.kind === "run_segment")).toBe(true);
    }
    expect("refused" in FRICTION_LOSS_CHART_SOURCE.read(emptyModel(), { mode: "points" })).toBe(true);
  });
});
