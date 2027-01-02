/**
 * @jest-environment node
 *
 * Kernel built-in `CALCULATION_CHART_SOURCE` (`id: "calculation"`, #2505 PR 6):
 *  - reads evaluated numeric lines (inputs, lookups, steps) of a live calculation block
 *  - converts SI automatically when all numeric lines share a physical unit kind
 *  - falls back cleanly to dimensionless values + unit column for mixed-unit calcs
 *  - updates live and flags sheet impact (`findImpactedSheets`) when bound inputs change
 *  - refuses deleted, non-calc, unknown-template, and empty-result blocks
 */
import {
  CALCULATION_CHART_SOURCE,
  DEFAULT_SETTINGS,
  asElementId,
  asRevision,
  chartSource,
  commandSchema,
  evaluateChart,
  executeCommand,
  findImpactedSheets,
  withUpgradePolicy,
  type ChartDefinition,
  type ModelState,
} from "../src";
import { CALC_SHEET_POINT, type CalcSheetTemplateRow } from "../src/calc-sheets/point";
import { PackSet, contribute, definePack, withPackSet } from "../src/packs";

function baseModel(): ModelState {
  return {
    modelId: "calc-chart-test",
    revision: asRevision(0),
    elements: {},
    connections: [],
    settings: DEFAULT_SETTINGS,
  };
}

function run(start: ModelState, ...commands: readonly unknown[]): ModelState {
  let state = start;
  for (const raw of commands) {
    const cmd = commandSchema.parse(raw);
    const res = withUpgradePolicy(() => true, () => executeCommand(state, cmd));
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
    state = res.model;
  }
  return state;
}

const UNIFORM_LENGTH_CALC: CalcSheetTemplateRow = {
  id: "acme.span_lengths",
  label: "Span length summary",
  build: (model, req) => {
    const level = req.subjectId ? model.elements[req.subjectId] : undefined;
    const lenFt = level?.kind === "level" ? level.elevationMm / 304.8 : 20;
    return {
      template: "acme.span_lengths",
      title: "Span Length Summary",
      inputs: [
        { key: "clear_span", label: "Clear span", unit: "ft", bind: { from: "typed", value: lenFt } },
        { key: "bearing", label: "Bearing each end", unit: "in", bind: { from: "typed", value: 12 } },
      ],
      lookups: [],
      steps: [
        { key: "total_len", label: "Total length", formula: "{clear_span} + {bearing} / 12", unit: "ft" },
      ],
      checks: [],
      citations: [{ section: "ACME §1.1", edition: "2026" }],
      result: { key: "total_len", label: "Total length" },
      ...(req.subjectId ? { reads: [req.subjectId] } : {}),
    };
  },
};

const MIXED_UNITS_CALC: CalcSheetTemplateRow = {
  id: "acme.mixed_calc",
  label: "Mixed unit calc",
  build: () => ({
    template: "acme.mixed_calc",
    title: "Mixed Unit Calc",
    inputs: [
      { key: "temp", label: "Supply temperature", unit: "degF", bind: { from: "typed", value: 140 } },
      { key: "press", label: "Working pressure", unit: "psi", bind: { from: "typed", value: 85 } },
    ],
    lookups: [],
    steps: [
      { key: "ratio", label: "Supply temperature", formula: "{temp} / {press}", unit: "1" },
    ],
    checks: [],
    citations: [],
    result: { key: "ratio", label: "Ratio" },
  }),
};

const EMPTY_WITHHELD_CALC: CalcSheetTemplateRow = {
  id: "acme.empty_calc",
  label: "Withheld calc",
  build: () => ({
    template: "acme.empty_calc",
    title: "Withheld Calc",
    inputs: [],
    lookups: [],
    steps: [{ key: "ans", label: "Answer", formula: "1", unit: "ft", withheld: "Add design load first." }],
    checks: [],
    citations: [],
    result: { key: "ans", label: "Answer" },
  }),
};

const TEST_PACK = PackSet.create([
  definePack({ id: "acme", version: "1.0.0", kernel: "^1.0.0", name: "Acme" }, [
    contribute(CALC_SHEET_POINT, [UNIFORM_LENGTH_CALC, MIXED_UNITS_CALC, EMPTY_WITHHELD_CALC]),
  ]),
]);

describe("CALCULATION_CHART_SOURCE (kernel.chart_source, #2505 PR 6)", () => {
  it("is registered as a built-in chart source alongside schedule and table", () => {
    expect(chartSource("calculation")).toBe(CALCULATION_CHART_SOURCE);
  });

  it("evaluates uniform-unit calc blocks with automatic imperial/metric SI conversion and tracks sheet impact", () => {
    withPackSet(TEST_PACK, () => {
      const m0 = run(
        baseModel(),
        { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 6096 },
        { type: "create_sheet", sheetId: "s-calc", number: "S-101", name: "Calcs" },
        { type: "create_sheet", sheetId: "s-chart", number: "S-102", name: "Charts" },
        {
          type: "add_field_block",
          itemId: "blk-span",
          sheetId: "s-calc",
          at: { x: 20, y: 20 },
          block: {
            template: "Span summary",
            title: "BEAM SPAN",
            subjectId: "L2",
            calc: { template: "acme.span_lengths" },
          },
        },
      );

      const choices = CALCULATION_CHART_SOURCE.choices(m0);
      expect(choices).toEqual([{ label: "BEAM SPAN (S-101)", params: { blockId: "blk-span" } }]);

      const def: ChartDefinition = {
        v: 1,
        space: "xy",
        sources: [{ id: "c", source: "calculation", params: { blockId: "blk-span" } }],
        layers: [{ id: "l1", source: "c", mark: "bar", fields: { x: "label", y: "value" } }],
      };

      const m1 = run(
        m0,
        { type: "create_view", viewId: "v-calc", name: "Beam Span Chart", viewType: "chart", props: { chart: def } },
        { type: "place_viewport", viewportId: "vp-calc", sheetId: "s-chart", viewId: "v-calc", center: { x: 250, y: 200 } },
      );

      const us = evaluateChart(m1, def);
      expect("refused" in us).toBe(false);
      if ("refused" in us) return;
      expect(us.drawing.y.unit).toBe("ft");
      expect(us.drawing.x.categories).toEqual(["Clear span", "Bearing each end", "Total length"]);
      expect(us.drawing.notes).toEqual(expect.arrayContaining([expect.stringContaining("ACME §1.1")]));
      // Clear span = 20 ft, Bearing = 12 in (1 ft), Total = 21 ft (in SI meters on drawing points)
      const pts = us.drawing.series[0]?.points.filter((p): p is NonNullable<typeof p> => p !== null) ?? [];
      expect(pts).toHaveLength(3);
      expect(pts[0]?.y).toBeCloseTo(6.096, 3);
      expect(pts[1]?.y).toBeCloseTo(0.3048, 4);
      expect(pts[2]?.y).toBeCloseTo(6.4008, 3);

      // Metric model converts the same SI length column automatically to mm (or explicit axis unit "m")
      const metric = evaluateChart({ ...m1, settings: { ...m1.settings, unitSystem: "metric" } }, def);
      expect("refused" in metric).toBe(false);
      if ("refused" in metric) return;
      expect(metric.drawing.y.unit).toBe("mm");

      const metersDef: ChartDefinition = { ...def, axes: { y: { unit: "m" } } };
      const inMeters = evaluateChart(m1, metersDef);
      expect("refused" in inMeters).toBe(false);
      if ("refused" in inMeters) return;
      expect(inMeters.drawing.y.unit).toBe("m");

      // Editing the bound level moves the chart values AND marks sheet s-chart as impacted
      const m2 = run(m1, { type: "update_level", levelId: "L2", elevationMm: 9144 });
      const impacted = findImpactedSheets(m1, m2).map((s) => s.sheetId);
      expect(impacted).toContain("s-chart");
      const after = evaluateChart(m2, def);
      expect("refused" in after).toBe(false);
      if ("refused" in after) return;
      const afterPts = after.drawing.series[0]?.points.filter((p): p is NonNullable<typeof p> => p !== null) ?? [];
      expect(afterPts[0]?.y).toBeCloseTo(9.144, 3);
      expect(afterPts[2]?.y).toBeCloseTo(9.4488, 3);
    });
  });

  it("handles mixed-unit calculations cleanly and disambiguates duplicate labels", () => {
    withPackSet(TEST_PACK, () => {
      const m = run(
        baseModel(),
        { type: "create_sheet", sheetId: "s1", number: "M-101", name: "Mech" },
        {
          type: "add_field_block",
          itemId: "blk-mixed",
          sheetId: "s1",
          at: { x: 20, y: 20 },
          block: { template: "Mixed", title: "MIXED", calc: { template: "acme.mixed_calc" } },
        },
      );

      const def: ChartDefinition = {
        v: 1,
        space: "xy",
        sources: [{ id: "c", source: "calculation", params: { blockId: "blk-mixed" } }],
        layers: [{ id: "l1", source: "c", mark: "bar", fields: { x: "label", y: "value" } }],
      };
      const res = evaluateChart(m, def);
      expect("refused" in res).toBe(false);
      if ("refused" in res) return;
      expect(res.drawing.y.unit).toBe("1");
      // Duplicate "Supply temperature" labels disambiguated by key so unaggregated bar succeeds
      expect(res.drawing.x.categories).toEqual(["Supply temperature (temp) [degF]", "Working pressure [psi]", "Supply temperature (ratio)"]);
      expect(res.drawing.notes).toContain("Units vary by line. Compare values only within the same unit.");
      const group = (x: string, aggregate: "sum" | "count") => evaluateChart(m, {
        ...def, layers: [{ id: "l1", source: "c", mark: "bar", fields: { x, y: "value" }, aggregate }],
      });
      expect(group("part", "sum")).toHaveProperty("refused", expect.stringContaining("mixes units"));
      expect(group("part", "count")).toHaveProperty("drawing");
      expect(group("unit", "sum")).toHaveProperty("drawing");
    });
  });

  it("refuses missing/deleted, non-calculation, unknown-template, and empty-result blocks cleanly", () => {
    withPackSet(TEST_PACK, () => {
      const m = run(
        baseModel(),
        { type: "create_sheet", sheetId: "s1", number: "G-101", name: "General" },
        {
          type: "add_field_block",
          itemId: "blk-text",
          sheetId: "s1",
          at: { x: 20, y: 20 },
          block: { template: "Plain note block" },
        },
        {
          type: "add_field_block",
          itemId: "blk-empty",
          sheetId: "s1",
          at: { x: 20, y: 80 },
          block: { template: "Empty", calc: { template: "acme.empty_calc" } },
        },
      );

      expect(CALCULATION_CHART_SOURCE.read(m, { blockId: "missing" })).toHaveProperty("refused");
      expect(CALCULATION_CHART_SOURCE.read(m, { blockId: "blk-text" })).toHaveProperty("refused");
      const emptyRes = CALCULATION_CHART_SOURCE.read(m, { blockId: "blk-empty" });
      expect("refused" in emptyRes).toBe(true);
      if ("refused" in emptyRes) expect(emptyRes.refused).toContain("Add design load first");

      // Deleted calc block refuses cleanly
      const deleted = {
        ...m,
        elements: { ...m.elements, "blk-empty": { ...m.elements["blk-empty"]!, id: asElementId("blk-empty"), deleted: true } },
      } as ModelState;
      expect(CALCULATION_CHART_SOURCE.read(deleted, { blockId: "blk-empty" })).toHaveProperty("refused");
    });
  });
});
