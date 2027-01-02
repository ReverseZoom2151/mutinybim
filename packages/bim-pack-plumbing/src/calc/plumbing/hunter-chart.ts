import { defineChartSource, type ChartColumn, type ChartData, type ChartKind, type ChartSource, type ModelState } from "@permitzip/bim-kernel";
import { toSI } from "@permitzip/bim-units";
import { z } from "zod";
import { ASHRAE_CURVES, type CurvePoint } from "../packs/hunter/curves";
import { FRICTION_LOSS_CHART_KIND, FRICTION_LOSS_CHART_SOURCE } from "./friction-chart";
import { waterDesignPoints } from "./system-sizing";

/**
 * The Hunter curve chart the firm puts on its sheets: the ASHRAE modified
 * curves A–D (and any firm or IPC Appendix E curve a system uses), with each
 * domestic water system's design point (total fixture units at its source,
 * the gpm its curve reads there). Plain data, in chart units; the Plumbing
 * tab draws it on screen and as a printable image.
 */

export interface HunterChartCurve {
  readonly id: string;
  readonly label: string;
  readonly points: readonly CurvePoint[];
  /** A curve some system in the model sizes on. */
  readonly used: boolean;
}

export interface HunterChartPoint {
  readonly systemId: string;
  readonly systemName: string;
  readonly curveId: string;
  readonly wsfu: number;
  readonly gpm: number;
}

export interface HunterChart {
  readonly title: string;
  readonly curves: readonly HunterChartCurve[];
  readonly points: readonly HunterChartPoint[];
  /** Systems that have no curve yet, and what to do. */
  readonly missing: ReadonlyArray<{ readonly systemName: string; readonly reason: string }>;
  readonly axes: { readonly x: string; readonly y: string; readonly xMax: number; readonly yMax: number };
  readonly source: string;
}

const niceCeil = (v: number, step: number) => Math.max(step, Math.ceil(v / step) * step);

export function hunterChart(model: ModelState): HunterChart {
  const systems = waterDesignPoints(model);
  const used = new Set(systems.flatMap((s) => (s.curve ? [s.curve.id] : [])));
  const curves: HunterChartCurve[] = Object.values(ASHRAE_CURVES).map((c) => ({ id: c.id, label: c.label, points: c.points, used: used.has(c.id) }));
  for (const s of systems) {
    if (!s.curve || s.curve.id.startsWith("ashrae") || s.curve.id === "legacy_fit" || curves.some((c) => c.id === s.curve?.id)) continue;
    curves.push({ id: s.curve.id, label: s.curve.label, points: s.curve.points, used: true });
  }
  const points = systems.flatMap((s): HunterChartPoint[] => (s.curve && s.gpm !== null && s.wsfu > 0 ? [{ systemId: s.systemId, systemName: s.systemName, curveId: s.curve.id, wsfu: s.wsfu, gpm: s.gpm }] : []));
  const missing = systems.flatMap((s) => (!s.curve ? [{ systemName: s.systemName, reason: s.curveNote ?? "Choose a demand curve." }] : []));
  const maxX = niceCeil(Math.max(400, ...points.map((p) => p.wsfu)), 100);
  // Tall enough for every curve across the chart, so none runs off the top.
  const maxY = Math.max(100, ...points.map((p) => p.gpm), ...curves.flatMap((c) => c.points.filter((p) => p.wsfu <= maxX).map((p) => p.gpm)));
  return {
    title: "Modified Hunter's curve (estimated demand)",
    curves,
    points,
    missing,
    axes: { x: "Fixture units", y: "Gallons per minute", xMax: niceCeil(maxX, 100), yMax: niceCeil(maxY, 20) },
    source: "ASHRAE modified Hunter curves A (restaurants), B (hospitals, nursing homes, dormitories, hotels), C (apartments), D (offices, schools); digitized from PermitZIP's issued sheet",
  };
}

/** The Hunter chart as sheet chart data: every curve, the ones the model uses heavier, each system's design point marked. `curves` limits it to those curve ids. */
export function hunterChartData(chart: HunterChart, curves?: readonly string[]): ChartData {
  const shown = curves && curves.length > 0 ? chart.curves.filter((c) => curves.includes(c.id)) : chart.curves;
  return {
    title: chart.title,
    x: { label: chart.axes.x, min: 0, max: chart.axes.xMax, step: niceCeil(chart.axes.xMax / 8, 50) },
    y: { label: chart.axes.y, min: 0, max: chart.axes.yMax, step: niceCeil(chart.axes.yMax / 6, 10) },
    series: shown.map((c) => ({ id: c.id, label: c.label, points: c.points.map((p) => ({ x: p.wsfu, y: p.gpm })), emphasis: c.used })),
    markers: chart.points.filter((p) => shown.some((c) => c.id === p.curveId)).map((p) => ({ at: { x: p.wsfu, y: p.gpm }, label: `${p.systemName}: ${p.wsfu} WSFU, ${p.gpm} gpm` })),
    note: chart.source,
  };
}

/** The Hunter curve as a sheet chart kind (contributed at `kernel.chart_kind`). Param `curves`: comma-separated curve ids; absent: all. */
export const HUNTER_CHART_KIND: ChartKind = {
  id: "plumbing.hunter_curve",
  label: "Hunter curve (water demand)",
  evaluate: (model, params) => {
    const chart = hunterChart(model);
    const curves = typeof params.curves === "string" ? params.curves.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
    if (curves && !curves.some((id) => chart.curves.some((c) => c.id === id))) return { reason: `No demand curve ${curves.join(", ")}; the curves are ${chart.curves.map((c) => c.id).join(", ")}` };
    return hunterChartData(chart, curves);
  },
};

/**
 * Every plumbing sheet chart kind. The add-on contributes them at
 * `kernel.chart_kind`, so a chart figure draws its axes, curves and design
 * points in every host that installs the add-on (the editor, print, the model
 * server, scripts).
 */
export const BIM_CALC_CHART_KINDS: readonly ChartKind[] = [HUNTER_CHART_KIND, FRICTION_LOSS_CHART_KIND];

export const HUNTER_CHART_SOURCE_ID = "plumbing.hunter_curve";

const HUNTER_SOURCE_PARAMS = z.strictObject({
  mode: z.enum(["curves", "points"]).optional(),
  curves: z.array(z.string().trim().min(1)).max(12).optional(),
});

const HUNTER_READS = { kinds: ["mep_system", "run_segment", "part", "load_point"], connections: true } as const;

/**
 * Live chart-view source (`kernel.chart_source`): ASHRAE modified Hunter demand
 * curves (WSFU vs flow) or each modeled domestic water system's design point.
 */
export const HUNTER_CHART_SOURCE = defineChartSource({
  id: HUNTER_CHART_SOURCE_ID,
  label: "Hunter curve (water demand)",
  params: HUNTER_SOURCE_PARAMS,
  choices: () => [
    { label: "All Hunter curves (ASHRAE A–D)", params: { mode: "curves" as const } },
    { label: "Modeled water systems (design points)", params: { mode: "points" as const } },
  ],
  read: (model, params) => {
    const chart = hunterChart(model);
    if (params.curves && params.curves.length > 0) {
      const validIds = new Set(chart.curves.map((c) => c.id));
      const unknown = params.curves.filter((id) => !validIds.has(id));
      if (unknown.length > 0) {
        return {
          refused: `No demand curve ${unknown.join(", ")}; available curves are ${chart.curves.map((c) => c.id).join(", ")}.`,
          reads: HUNTER_READS,
        };
      }
    }
    const shownCurves = params.curves && params.curves.length > 0 ? chart.curves.filter((c) => params.curves?.includes(c.id)) : chart.curves;
    const shownIds = new Set(shownCurves.map((c) => c.id));

    if (params.mode === "points") {
      const pts = chart.points.filter((p) => shownIds.has(p.curveId));
      if (pts.length === 0) {
        return {
          refused: "No modeled domestic water systems with fixture units and a demand curve yet. Size a water system or pick the reference curves instead.",
          reads: HUNTER_READS,
        };
      }
      const columns: ChartColumn[] = [
        { id: "wsfu", label: "Fixture units (WSFU)", values: { type: "quantity", kind: "dimensionless", values: Float64Array.from(pts, (p) => p.wsfu) } },
        { id: "flow", label: "Peak demand flow", unit: "gpm", values: { type: "quantity", kind: "flow_liquid", values: Float64Array.from(pts, (p) => toSI(p.gpm, "gpm")) } },
        { id: "curve", label: "Demand curve", values: { type: "text", values: pts.map((p) => p.curveId) } },
        { id: "system", label: "System", values: { type: "text", values: pts.map((p) => p.systemName) } },
      ];
      return {
        rowCount: pts.length,
        rowsAre: "water systems",
        elementIds: pts.map((p) => p.systemId),
        columns,
        notes: [chart.source],
        status: { kind: "live" },
        reads: HUNTER_READS,
      };
    }

    const rows: Array<{ readonly wsfu: number; readonly gpm: number; readonly curve: string }> = [];
    for (const c of shownCurves) {
      for (const p of c.points) rows.push({ wsfu: p.wsfu, gpm: p.gpm, curve: c.label });
    }
    const columns: ChartColumn[] = [
      { id: "wsfu", label: "Fixture units (WSFU)", values: { type: "quantity", kind: "dimensionless", values: Float64Array.from(rows, (r) => r.wsfu) } },
      { id: "flow", label: "Estimated demand", unit: "gpm", values: { type: "quantity", kind: "flow_liquid", values: Float64Array.from(rows, (r) => toSI(r.gpm, "gpm")) } },
      { id: "curve", label: "Curve", values: { type: "text", values: rows.map((r) => r.curve) } },
    ];
    return {
      rowCount: rows.length,
      rowsAre: "curve points",
      columns,
      notes: [chart.source],
      status: { kind: "live" },
      reads: HUNTER_READS,
    };
  },
});

export const BIM_CALC_CHART_SOURCES: readonly ChartSource[] = [HUNTER_CHART_SOURCE, FRICTION_LOSS_CHART_SOURCE];
