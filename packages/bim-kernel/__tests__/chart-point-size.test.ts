/**
 * @jest-environment node
 *
 * Point size on scatter charts (#5280): a number column sizes each point, a
 * size legend says what the sizes mean, the radius stays between two bounds,
 * and rows with no size or a negative one are left off with a reason. Size is
 * the only thing that changes, never ink, so a black and white print keeps it.
 */
import {
  CHART_MAX_SIZED_POINTS,
  CHART_POINT_RADIUS_MM,
  DEFAULT_SETTINGS,
  asRevision,
  chartDefinitionSchema,
  chartPointRadius,
  evaluateChart,
  type ChartDefinition,
  type ChartDrawing,
  type ModelState,
  type Primitive,
} from "../src";
import { estimateTextWidthMm } from "../src/drawing/table-blocks";
import { drawChart } from "../src/charts/layout";

type Cell = string | number | null;
const model: ModelState = { modelId: "point-size", revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: "imperial" } };

const COLUMNS = [
  { id: "room", label: "ROOM" },
  { id: "area", label: "AREA", unit: "ft2" },
  { id: "people", label: "PEOPLE" },
  { id: "volume", label: "VOLUME", unit: "ft3" },
] as const;
const ROWS: Cell[][] = [
  ["Lobby", 400, 12, 4000],
  ["Cafe", 300, 20, 3000],
  ["Office", 600, 30, 6000],
  ["Store", 100, 1, 0],
];

function sized(rows: readonly (readonly Cell[])[], layers: readonly Record<string, unknown>[], columns: readonly { id: string; label: string; unit?: string }[] = COLUMNS): ChartDefinition {
  return chartDefinitionSchema.parse({
    v: 1,
    space: "xy",
    sources: [{ id: "t", source: "table", params: { columns: columns.map((c) => ({ ...c })), rows: rows.map((r) => [...r]) } }],
    layers: layers.map((l, i) => ({ id: `l${i}`, source: "t", ...l })),
  });
}

function drawn(def: ChartDefinition): ChartDrawing {
  const result = evaluateChart(model, def);
  if ("refused" in result) throw new Error(result.refused);
  return result.drawing;
}

function why(def: ChartDefinition): string {
  const result = evaluateChart(model, def);
  if (!("refused" in result)) throw new Error("Expected a refusal");
  return result.refused;
}

const SCATTER = { mark: "scatter", fields: { x: "area", y: "people", size: "volume", label: "room" } };
const FT3 = 0.028316846592;

describe("point size on scatter charts", () => {
  it("sizes each point from its column and reads the scale in the column's unit", () => {
    const d = drawn(sized(ROWS, [SCATTER]));
    const points = d.series[0]?.points ?? [];
    expect(points.map((p) => p?.label)).toEqual(["Lobby", "Cafe", "Office", "Store"]);
    expect(points.map((p) => Math.round((p?.size ?? Number.NaN) / FT3))).toEqual([4000, 3000, 6000, 0]);
    expect(d.size).toMatchObject({ kind: "volume", unit: "ft3" });
    expect(d.size?.label).toMatch(/VOLUME/);
    // Round values, never zero, at most three, the largest at or above the data.
    const ticks = d.size?.ticks ?? [];
    expect(ticks.length).toBeGreaterThan(0);
    expect(ticks.length).toBeLessThanOrEqual(3);
    expect(ticks.every((t) => t.at > 0)).toBe(true);
    expect((d.size?.max ?? 0) / FT3).toBeGreaterThanOrEqual(6000 - 1e-6);
    expect(d.notes).toEqual([]);
  });

  it("keeps every radius between its bounds, zero at the smallest, area in step with value", () => {
    const scale = drawn(sized(ROWS, [SCATTER])).size;
    if (!scale) throw new Error("no size scale");
    expect(chartPointRadius(scale, 0)).toBeCloseTo(CHART_POINT_RADIUS_MM.min);
    expect(chartPointRadius(scale, scale.max)).toBeCloseTo(CHART_POINT_RADIUS_MM.max);
    expect(chartPointRadius(scale, scale.max * 50)).toBeCloseTo(CHART_POINT_RADIUS_MM.max);
    expect(chartPointRadius(scale, -1)).toBeCloseTo(CHART_POINT_RADIUS_MM.min);
    const area = (v: number) => chartPointRadius(scale, v) ** 2 - CHART_POINT_RADIUS_MM.min ** 2;
    expect(area(scale.max / 2) * 2).toBeCloseTo(area(scale.max));
  });

  it("leaves off a row with no size or a negative one, and says why under the chart", () => {
    const d = drawn(sized([...ROWS, ["Closet", 50, 0, null], ["Shaft", 20, 0, -30], ["Void", 10, 0, -5]], [SCATTER]));
    expect(d.series[0]?.points.map((p) => p?.label)).toEqual(["Lobby", "Cafe", "Office", "Store"]);
    expect(d.notes).toEqual(["1 of 7 rows has no value for VOLUME", "2 points aren't drawn: VOLUME is below zero, and a point's size can't be"]);
  });

  it("refuses a size where it can't mean anything, in words", () => {
    expect(why(sized(ROWS, [{ mark: "line", fields: { x: "area", y: "people", size: "volume" } }]))).toBe("The line sets a point size, and only scatter points take one. Draw it as scatter, or leave size out");
    expect(why(sized(ROWS, [{ mark: "scatter", fields: { x: "area", y: "people", size: "room" } }]))).toBe("The scatter: point size takes a number, and ROOM is text");
    expect(why(sized(ROWS, [{ mark: "scatter", fields: { x: "area", y: "people", size: "volume" }, aggregate: "sum" }]))).toMatch(/points sized by VOLUME can't be combined/);
    const temperature = [...COLUMNS, { id: "temp", label: "TEMP", unit: "degF" }];
    expect(why(sized(ROWS.map((r) => [...r, 70]), [{ mark: "scatter", fields: { x: "area", y: "people", size: "temp" } }], temperature))).toBe("A point's size grows from zero, and zero on TEMP doesn't mean none. Put it on an axis instead");
    expect(why(sized(ROWS, [SCATTER, { mark: "scatter", fields: { x: "area", y: "people", size: "area" } }]))).toMatch(/Point sizes can't mix VOLUME \(volume\) and AREA \(area\)/);
  });

  it("refuses more sized points than can be told apart", () => {
    // A typed table holds 2,000 rows, so two of them, one layer each.
    const half = (from: number) => Array.from({ length: CHART_MAX_SIZED_POINTS / 2 + 1 }, (_, i) => [`R${from + i}`, from + i, i, i]);
    const table = (id: string, rows: Cell[][]) => ({ id, source: "table", params: { columns: COLUMNS.map((c) => ({ ...c })), rows } });
    const def = chartDefinitionSchema.parse({ v: 1, space: "xy", sources: [table("a", half(0)), table("b", half(5000))], layers: [{ id: "a", source: "a", ...SCATTER }, { id: "b", source: "b", ...SCATTER }] });
    expect(why(def)).toMatch(/sizes 2002 points, and more than 2000 can't be told apart/);
  });

  it("leaves a chart without a size field as it was", () => {
    const d = drawn(sized(ROWS, [{ mark: "scatter", fields: { x: "area", y: "people" } }]));
    expect(d.size).toBeUndefined();
    expect(d.series[0]?.points.every((p) => p?.size === undefined)).toBe(true);
  });

  describe("on paper", () => {
    const paper = (def: ChartDefinition): Primitive[] => drawChart(evaluateChart(model, def), { x: 0, y: 0 }, { x: 200, y: 130 });
    /** A circle symbol is a 12-point fill; its radius is half its width. */
    const circles = (out: readonly Primitive[]) =>
      out.flatMap((p) => {
        if (p.kind !== "fill" || p.points.length !== 12) return [];
        const xs = p.points.map((q) => q.x);
        return [{ r: (Math.max(...xs) - Math.min(...xs)) / 2, solid: p.grey === 0, at: p.points[0] }];
      });

    it("draws each point at its own size, the largest first, and prints a size legend", () => {
      const out = paper(sized(ROWS, [SCATTER]));
      const dots = circles(out).filter((c) => c.solid);
      expect(dots).toHaveLength(4);
      const radii = dots.map((c) => c.r);
      expect(radii).toEqual([...radii].sort((a, b) => b - a));
      for (const r of radii) {
        expect(r).toBeGreaterThanOrEqual(CHART_POINT_RADIUS_MM.min - 1e-6);
        expect(r).toBeLessThanOrEqual(CHART_POINT_RADIUS_MM.max + 1e-6);
      }
      expect(radii[0]).toBeGreaterThan((radii[radii.length - 1] ?? 0) * 2);
      const legend = circles(out).filter((c) => !c.solid);
      expect(legend.length).toBe(drawn(sized(ROWS, [SCATTER])).size?.ticks.length);
      expect(out.some((p) => p.kind === "text" && p.text.startsWith("Point size: VOLUME"))).toBe(true);
    });

    it("wraps the complete size key on a narrow sheet", () => {
      const def = sized([["A", 1, 1, 1], ["B", 2, 2, 100]], [SCATTER]);
      const out = drawChart(evaluateChart(model, def), { x: 10, y: 0 }, { x: 40, y: 150 });
      const ticks = drawn(def).size?.ticks ?? [];
      expect(ticks.length).toBeGreaterThan(0);
      for (const tick of ticks) {
        expect(out.some(p => p.kind === "text" && p.text === tick.label && p.at.y > 100 &&
          p.at.x >= 10 && p.at.x + estimateTextWidthMm(p.text, p.size, false) <= 50)).toBe(true);
      }
    });

    it("paints larger points first even when the large series comes last", () => {
      const out = paper(sized([["A", 1, 1, 1], ["B", 1, 1, 100]], [{ mark: "scatter", fields: { ...SCATTER.fields, series: "room" } }]));
      const marks = out.flatMap(p => {
        if (p.kind !== "fill" || !p.points.every(q => q.x > 45 && q.x < 160 && q.y > 20 && q.y < 90)) return [];
        const xs = p.points.map(q => q.x);
        return [Math.max(...xs) - Math.min(...xs)];
      });
      expect(marks).toHaveLength(2);
      expect(marks[0]).toBeGreaterThan(marks[1] ?? 0);
    });

    it("tells sizes apart without ink: nothing it prints carries a color", () => {
      const out = paper(sized(ROWS, [SCATTER]));
      expect(out.filter((p) => "color" in p && p.color !== undefined)).toEqual([]);
    });

    it("prints the same as before when no point is sized", () => {
      const out = paper(sized(ROWS, [{ mark: "scatter", fields: { x: "area", y: "people" } }]));
      expect(out.some((p) => p.kind === "text" && p.text.startsWith("Point size"))).toBe(false);
      const radii = new Set(circles(out).map((c) => c.r.toFixed(3)));
      expect(radii.size).toBe(1);
    });
  });
});
