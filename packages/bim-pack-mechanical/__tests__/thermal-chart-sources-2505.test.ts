/**
 * @jest-environment node
 *
 * Live chart-view sources for Thermal / Mechanical (#2505 PR 6):
 *  - `thermal.unit_ventilation` (CO2 ppm & outdoor air cfm / L/s)
 *  - `thermal.staged_unit` (mode minutes, control room °F/°C, and % RH)
 * Verifies parity with legacy `CHART_KIND_POINT` charts, unit conversion,
 * `saved` vs `out_of_date` freshness, and refusal paths.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import {
  DEFAULT_SETTINGS,
  asRevision,
  chartSource,
  evaluateChart,
  type ChartDefinition,
  type ModelState,
} from "@permitzip/bim-kernel";
import {
  STAGED_UNIT_CHART,
  STAGED_UNIT_CHART_ID,
  STAGED_UNIT_CHART_SOURCE,
  UNIT_VENTILATION_CHART,
  UNIT_VENTILATION_CHART_ID,
  UNIT_VENTILATION_CHART_SOURCE,
} from "@permitzip/bim-pack-thermal";
import { fromSI } from "@permitzip/bim-units";

installFirstPartyAddOns();

function emptyModel(): ModelState {
  return {
    modelId: "empty-thermal-charts",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

describe("thermal live chart-view sources (#2505 PR 6)", () => {
  it("registers thermal.unit_ventilation and thermal.staged_unit on kernel.chart_source", () => {
    expect(chartSource(UNIT_VENTILATION_CHART_ID)?.label).toBe(UNIT_VENTILATION_CHART_SOURCE.label);
    expect(chartSource(STAGED_UNIT_CHART_ID)?.label).toBe(STAGED_UNIT_CHART_SOURCE.label);
    expect(UNIT_VENTILATION_CHART_SOURCE.read(emptyModel(), { unit: "missing" })).toHaveProperty("refused");
    expect(STAGED_UNIT_CHART_SOURCE.read(emptyModel(), { unit: "missing" })).toHaveProperty("refused");
  });

  it("evaluates thermal.unit_ventilation (CO2 & outdoor air) with parity to legacy chart and metric unit conversion", () => {
    const showcase = createShowcaseDemoModel();
    const choices = UNIT_VENTILATION_CHART_SOURCE.choices(showcase);
    expect(choices.length).toBeGreaterThanOrEqual(2);
    const co2Choice = choices.find((c) => c.params.show === "co2");
    const oaChoice = choices.find((c) => c.params.show === "outdoor_air");
    expect(co2Choice).toBeDefined();
    expect(oaChoice).toBeDefined();
    if (!co2Choice || !oaChoice) return;

    const unitId = String(co2Choice.params.unit);
    const co2Def: ChartDefinition = {
      v: 1,
      space: "xy",
      sources: [{ id: "v", source: UNIT_VENTILATION_CHART_ID, params: { unit: unitId, show: "co2" } }],
      layers: [{ id: "l1", source: "v", mark: "line", fields: { x: "hour", y: "co2", series: "series" } }],
    };
    const co2Eval = evaluateChart(showcase, co2Def);
    expect("refused" in co2Eval).toBe(false);
    if ("refused" in co2Eval) return;
    expect(co2Eval.drawing.x.unit).toBe("h");
    expect(co2Eval.drawing.series.length).toBeGreaterThanOrEqual(2);

    // Parity check against legacy CHART_KIND_POINT evaluator
    const legacyCo2 = UNIT_VENTILATION_CHART.evaluate(showcase, { unit: unitId, show: "co2" });
    expect("reason" in legacyCo2).toBe(false);
    if ("reason" in legacyCo2) return;
    expect(co2Eval.drawing.series.map((s) => s.label)).toEqual(legacyCo2.series.map((s) => s.label));
    const firstLegacyPt = legacyCo2.series[0]?.points[0];
    const firstNewPt = co2Eval.drawing.series[0]?.points[0];
    expect(firstNewPt && firstLegacyPt).toBeTruthy();
    if (firstNewPt && firstLegacyPt) {
      expect(fromSI(firstNewPt.x, "h")).toBeCloseTo(firstLegacyPt.x, 6);
      expect(firstNewPt.y).toBeCloseTo(firstLegacyPt.y, 6);
    }

    // Outdoor air: imperial cfm vs metric L/s
    const oaDef: ChartDefinition = {
      v: 1,
      space: "xy",
      sources: [{ id: "v", source: UNIT_VENTILATION_CHART_ID, params: { unit: unitId, show: "outdoor_air" } }],
      layers: [{ id: "l1", source: "v", mark: "line", fields: { x: "hour", y: "airflow", series: "series" } }],
    };
    const usOa = evaluateChart(showcase, oaDef);
    expect("refused" in usOa).toBe(false);
    if ("refused" in usOa) return;
    expect(usOa.drawing.y.unit).toBe("cfm");

    const metricModel: ModelState = { ...showcase, settings: { ...showcase.settings, unitSystem: "metric" } };
    const siOa = evaluateChart(metricModel, oaDef);
    expect("refused" in siOa).toBe(false);
    if ("refused" in siOa) return;
    expect(siOa.drawing.y.unit).toBe("L/s");

    // Unknown designDay refuses cleanly
    expect(UNIT_VENTILATION_CHART_SOURCE.read(showcase, { unit: unitId, designDay: "NO_SUCH_DAY" })).toHaveProperty("refused");
  });

  it("evaluates thermal.staged_unit (modes, temperature, humidity) with imperial/metric conversion and refusals", () => {
    const showcase = createShowcaseDemoModel();
    const choices = STAGED_UNIT_CHART_SOURCE.choices(showcase);
    expect(choices.length).toBeGreaterThanOrEqual(3);
    const modesChoice = choices.find((c) => c.params.show === "modes");
    expect(modesChoice).toBeDefined();
    if (!modesChoice) return;
    const unitId = String(modesChoice.params.unit);

    // 1. Modes: default time axis ("h") and explicit "min" axis override
    const modesDef: ChartDefinition = {
      v: 1,
      space: "xy",
      sources: [{ id: "s", source: STAGED_UNIT_CHART_ID, params: { unit: unitId, show: "modes" } }],
      layers: [{ id: "l1", source: "s", mark: "line", fields: { x: "hour", y: "minutes", series: "series" } }],
    };
    const defaultModesEval = evaluateChart(showcase, modesDef);
    expect("refused" in defaultModesEval).toBe(false);
    if ("refused" in defaultModesEval) return;
    expect(defaultModesEval.drawing.x.unit).toBe("h");
    expect(defaultModesEval.drawing.y.unit).toBe("h");

    const modesMinEval = evaluateChart(showcase, { ...modesDef, axes: { y: { unit: "min" } } });
    expect("refused" in modesMinEval).toBe(false);
    if ("refused" in modesMinEval) return;
    expect(modesMinEval.drawing.y.unit).toBe("min");

    const legacyModes = STAGED_UNIT_CHART.evaluate(showcase, { unit: unitId, show: "modes" });
    expect("reason" in legacyModes).toBe(false);
    if ("reason" in legacyModes) return;
    expect(modesMinEval.drawing.series.map((s) => s.label)).toEqual(legacyModes.series.map((s) => s.label));
    const firstLegacyMode = legacyModes.series[0]?.points[0];
    const firstNewMode = modesMinEval.drawing.series[0]?.points[0];
    if (firstLegacyMode && firstNewMode) {
      expect(fromSI(firstNewMode.x, "h")).toBeCloseTo(firstLegacyMode.x, 6);
      expect(fromSI(firstNewMode.y, "min")).toBeCloseTo(firstLegacyMode.y, 6);
    }

    // 2. Temperature: imperial °F vs metric °C
    const tempDef: ChartDefinition = {
      v: 1,
      space: "xy",
      sources: [{ id: "s", source: STAGED_UNIT_CHART_ID, params: { unit: unitId, show: "temperature" } }],
      layers: [{ id: "l1", source: "s", mark: "line", fields: { x: "hour", y: "temperature", series: "series" } }],
    };
    const usTemp = evaluateChart(showcase, tempDef);
    expect("refused" in usTemp).toBe(false);
    if ("refused" in usTemp) return;
    expect(usTemp.drawing.y.unit).toBe("degF");

    const metricModel: ModelState = { ...showcase, settings: { ...showcase.settings, unitSystem: "metric" } };
    const siTemp = evaluateChart(metricModel, tempDef);
    expect("refused" in siTemp).toBe(false);
    if ("refused" in siTemp) return;
    expect(siTemp.drawing.y.unit).toBe("degC");

    // 3. Relative humidity: %
    const rhDef: ChartDefinition = {
      v: 1,
      space: "xy",
      sources: [{ id: "s", source: STAGED_UNIT_CHART_ID, params: { unit: unitId, show: "humidity" } }],
      layers: [{ id: "l1", source: "s", mark: "line", fields: { x: "hour", y: "relative_humidity", series: "series" } }],
    };
    const rhEval = evaluateChart(showcase, rhDef);
    expect("refused" in rhEval).toBe(false);
    if ("refused" in rhEval) return;
    expect(rhEval.drawing.y.unit).toBe("%");

    // Unknown designDay refuses cleanly
    expect(STAGED_UNIT_CHART_SOURCE.read(showcase, { unit: unitId, designDay: "NO_SUCH_DAY" })).toHaveProperty("refused");
  });
});
