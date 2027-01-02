// SPDX-License-Identifier: Apache-2.0
import {
  ANALYSIS_RESULT_LIMITS,
  analysisInputDigest,
  analysisResultId,
  analysisResultOf,
  analysisResultStatus,
  analysisResultWords,
  defineChartSource,
  elementsOfKind,
  isLiveElement,
  partLabelOf,
  type AnalysisResultStatus,
  type AnalysisValue,
  type ChartColumn,
  type ChartData,
  type ChartKind,
  type ChartSeries,
  type Command,
  type ElementId,
  type ModelState,
} from "@permitzip/bim-kernel";
import { convert, toSI } from "@permitzip/bim-units";
import { z } from "zod";
import { chartAxis, clock, dayNames, hourKey, SUMMARY_KEY, unique } from "./saved-days";
import { roomCapacitanceNotes } from "./epjson/room-capacitance";
import type { ThermalSolveResult } from "./solver/types";
import type { VentilationResult, VentilationRoomResult, VentilationUnitResult } from "./solver/ventilation-readback";
import { thermalResultWatch } from "./unit-air-record";

/** The saved CO2 and outdoor airflow of a unit, and of a room (`analysisResultOf`). */
export const UNIT_VENTILATION_ANALYSIS = "thermal.unit_ventilation";
export const ROOM_AIR_QUALITY_ANALYSIS = "thermal.room_air_quality";

function unitValues(u: VentilationUnitResult, mode: string): readonly AnalysisValue[] {
  const why = (u.reason ?? "Not reported.").slice(0, 400);
  const v = (key: string, quantity: string, value: number | null, unit: string): AnalysisValue => ({ key, mode, quantity, value, unit, ...(value === null ? { reason: why } : {}) });
  const day = (quantity: string, value: number | null, unit: string): AnalysisValue => v(SUMMARY_KEY, quantity, value, unit);
  return [
    day("outdoor_air_least", u.outdoorAir.leastM3PerS, "m3/s"),
    day("outdoor_air_most", u.outdoorAir.mostM3PerS, "m3/s"),
    day("outdoor_air_mean", u.outdoorAir.meanM3PerS, "m3/s"),
    day("required_most", u.required?.mostM3PerS ?? null, "m3/s"),
    day("hours_short", u.required?.hoursShort ?? null, "h"),
    day("hours_at_minimum", u.hoursSetBy.minimum, "h"),
    day("hours_free_cooling", u.hoursSetBy.freeCooling, "h"),
    day("hours_exhaust", u.hoursSetBy.exhaust, "h"),
    day("hours_no_outdoor_air", u.hoursSetBy.noOutdoorAir, "h"),
    ...(u.sensor
      ? [day("gap_sensor", u.sensor.readingPpm, "ppm"), day("gap_worst_room", u.sensor.worstRoomPpm, "ppm"), day("gap_clock", clock(u.sensor.at), "h")]
      : [day("gap_sensor", null, "ppm")]),
    ...u.hours.flatMap((h, i) => {
      const key = hourKey(i + 1);
      const maybe = (quantity: string, value: number | null, unit: string): readonly AnalysisValue[] => (value === null ? [] : [v(key, quantity, value, unit)]);
      return [
        v(key, "outdoor_air", h.outdoorAirM3PerS, "m3/s"), ...maybe("required", h.requiredM3PerS, "m3/s"), ...maybe("control_minimum", h.targetM3PerS, "m3/s"),
        ...maybe("sensor", h.sensorPpm, "ppm"), ...maybe("worst_room", h.worstRoomPpm, "ppm"),
      ];
    }),
  ];
}

function roomValues(r: VentilationRoomResult, mode: string): readonly AnalysisValue[] {
  const why = (r.reason ?? "Not reported.").slice(0, 400);
  const v = (key: string, quantity: string, value: number | null, unit: string, reason = why): AnalysisValue => ({ key, mode, quantity, value, unit, ...(value === null ? { reason } : {}) });
  const peak = (what: string, p: VentilationRoomResult["co2"]): readonly AnalysisValue[] => [
    v(SUMMARY_KEY, `${what}_peak`, p?.peakPpm ?? null, "ppm"),
    v(SUMMARY_KEY, `${what}_peak_clock`, p ? clock(p.at) : null, "h"),
    v(SUMMARY_KEY, `${what}_hours_above_limit`, p?.hoursAboveLimit ?? null, "h", p ? "The run was given no limit." : why),
  ];
  return [
    v(SUMMARY_KEY, "people_most", r.mostPeople, "persons"),
    ...peak("co2", r.co2),
    ...(r.contaminant === undefined ? [] : peak("contaminant", r.contaminant)),
    ...r.hours.flatMap((h, i) => [
      ...(h.people === null ? [] : [v(hourKey(i + 1), "people", h.people, "persons")]),
      ...(h.co2Ppm === null ? [] : [v(hourKey(i + 1), "co2", h.co2Ppm, "ppm")]),
      ...(h.contaminantPpm === undefined ? [] : [v(hourKey(i + 1), "contaminant", h.contaminantPpm, "ppm")]),
    ]),
  ];
}

const RESPONSE_WORDS: Readonly<Record<VentilationUnitResult["response"], string>> = {
  fixed: "a fixed outdoor airflow",
  occupancy: "the room rates for the people scheduled",
  linear_reset: "a linear reset on CO2",
  two_position: "a CO2 setpoint and release",
  iaq_procedure: "EnergyPlus's indoor air quality procedure",
};

function runNotes(run: VentilationResult): readonly string[] {
  return [
    `Outdoor CO2 ${run.outdoorCo2Ppm} ppm${run.co2LimitPpm === null ? "" : `, hours counted above ${run.co2LimitPpm} ppm`}. Each person gives off ${run.peopleCo2M3PerSPerW.toExponential(2)} m³/s of CO2 for each watt of activity.`,
    ...(run.contaminant ? [`${run.contaminant.name}: ${run.contaminant.outdoorPpm} ppm outdoors${run.contaminant.limitPpm === null ? "" : `, hours counted above ${run.contaminant.limitPpm} ppm`}.`] : []),
    `Design days, ${run.timestepsPerHour} timesteps an hour. An hour's value is its average.`,
  ];
}

/**
 * The commands that save a run's CO2 and outdoor airflow, one record for each
 * unit and each room. Put them last in the batch, with the air states.
 */
export function ventilationCommands(model: ModelState, result: Pick<ThermalSolveResult, "status" | "engineVersion" | "watchedElementIds" | "ventilation" | "roomCapacitance">, run: { readonly ranAt: string }): readonly Command[] {
  const found = result.status === "succeeded" ? result.ventilation : undefined;
  if (!found || found.rooms.length === 0) return [];
  const modes = dayNames(unique(found.rooms.map((r) => r.designDay)));
  const modeOf = (day: string): string => modes.get(day) ?? "day";
  const watch = thermalResultWatch(model, result.watchedElementIds);
  const ranOnInputs = analysisInputDigest(model, watch);
  const save = (subjectId: ElementId, analysis: string, values: readonly AnalysisValue[], notes: readonly string[]): Command => ({
    type: "save_analysis_result", subjectId, analysis, source: "simulation", engine: "EnergyPlus", engineVersion: result.engineVersion, ranAt: run.ranAt,
    watchedIds: [...watch.watchedIds], watchedKinds: [...(watch.watchedKinds ?? [])], ranOnInputs,
    values: values.slice(0, ANALYSIS_RESULT_LIMITS.values), notes: unique(notes).map((n) => n.slice(0, 600)).slice(0, ANALYSIS_RESULT_LIMITS.notes),
  });
  const shared = [...runNotes(found), ...(result.roomCapacitance ? roomCapacitanceNotes(result.roomCapacitance) : [])];
  const units = unique(found.units.map((u) => u.equipmentId)).flatMap((id) => {
    const days = found.units.filter((u) => u.equipmentId === id);
    const [first] = days;
    if (!first) return [];
    const gap = days.flatMap((u) => (u.sensor ? [`${modeOf(u.designDay)}: at ${u.sensor.at} the ${u.sensor.place === "return" ? "return air" : "room"} sensor reads ${Math.round(u.sensor.readingPpm)} ppm and ${u.sensor.worstRoom} is at ${Math.round(u.sensor.worstRoomPpm)} ppm.`] : []));
    return [save(first.equipmentId, UNIT_VENTILATION_ANALYSIS, days.flatMap((u) => unitValues(u, modeOf(u.designDay))), [
      `Outdoor airflow follows ${RESPONSE_WORDS[first.response]} (${first.from}).`, ...gap, ...shared, ...found.notes.filter((n) => !/^[^:]+: /.test(n) || n.startsWith(`${first.equipmentMark || first.equipmentId}: `)),
    ])];
  });
  const rooms = unique(found.rooms.map((r) => r.spaceId)).flatMap((id) => {
    const days = found.rooms.filter((r) => r.spaceId === id);
    const [first] = days;
    return first ? [save(first.spaceId, ROOM_AIR_QUALITY_ANALYSIS, days.flatMap((r) => roomValues(r, modeOf(r.designDay))), shared)] : [];
  });
  return [...units, ...rooms];
}

export interface SavedVentilationDay {
  readonly designDay: string;
  /** By quantity, in the units the quantity is saved in (m³/s, ppm, h). Null: see `reasons`. */
  readonly values: Readonly<Record<string, number | null>>;
  /** One row for each hour, by the hour it ends. */
  readonly hours: readonly (Readonly<Record<string, number>> & { readonly hour: number })[];
}
export interface SavedVentilation {
  /** `out_of_date`: an input changed after the run. `not_simulated`: no result is saved. */
  readonly status: AnalysisResultStatus | "not_simulated";
  readonly run: string | null;
  readonly days: readonly SavedVentilationDay[];
  /** Why a value is null. */
  readonly reasons: readonly string[];
  readonly notes: readonly string[];
}

/** What a run saved about a unit's outdoor air, or a room's CO2. */
export function savedVentilation(model: Pick<ModelState, "elements">, id: ElementId): SavedVentilation {
  const saved = analysisResultOf(model.elements, id, model.elements[id]?.kind === "space" ? ROOM_AIR_QUALITY_ANALYSIS : UNIT_VENTILATION_ANALYSIS);
  if (!saved) return { status: "not_simulated", run: null, days: [], reasons: [], notes: [] };
  const days = unique(saved.values.map((v) => v.mode)).map((designDay): SavedVentilationDay => {
    const of = saved.values.filter((v) => v.mode === designDay);
    const hours = unique(of.map((v) => v.key).filter((k) => k !== SUMMARY_KEY)).map((key) => ({
      ...Object.fromEntries(of.flatMap((v) => (v.key === key && v.value !== null ? [[v.quantity, v.value] as const] : []))),
      hour: Number(key.slice(hourKey(0).length - 1)),
    }));
    return { designDay, values: Object.fromEntries(of.filter((v) => v.key === SUMMARY_KEY).map((v) => [v.quantity, v.value])), hours: hours.sort((a, b) => a.hour - b.hour) };
  });
  return {
    status: analysisResultStatus(model, saved), run: analysisResultWords(saved), days,
    reasons: unique(saved.values.flatMap((v) => (v.value === null && v.reason ? [v.reason] : []))), notes: saved.notes,
  };
}

function ventilationChartDay(saved: SavedVentilation, requested: unknown): SavedVentilationDay | undefined {
  if (requested) return saved.days.find(d => d.designDay === requested);
  const highest = (d: SavedVentilationDay): number => d.hours.reduce((max, h) => Math.max(max, h.worst_room ?? 0), 0);
  let best: SavedVentilationDay | undefined;
  let score = -Infinity;
  for (const day of saved.days) {
    const value = highest(day);
    if (value > score) { best = day; score = value; }
  }
  return best;
}

function ventilationSeries(co2: boolean) {
  return co2
      ? [
          { id: "worst_room", label: "Room with the most CO2" },
          { id: "sensor", label: "What the unit's CO2 sensor reads" },
        ]
      : [
          { id: "outdoor_air", label: "Outdoor air" },
          { id: "required", label: "What its rooms need for the people in them" },
          { id: "control_minimum", label: "Minimum the control asks for" },
        ];
}

export const UNIT_VENTILATION_CHART_ID = "thermal.unit_ventilation";
export const VENTILATION_CHART_SHOWS = ["co2", "outdoor_air"] as const;
export type VentilationChartShows = (typeof VENTILATION_CHART_SHOWS)[number];

/**
 * A unit's saved run over one design day: its CO2 sensor against its most
 * crowded room, or its outdoor airflow against what its rooms need. Params:
 * `unit` (element id), `show` (`co2` or `outdoor_air`), `designDay` (absent: the
 * day with the most CO2).
 */
export const UNIT_VENTILATION_CHART: ChartKind = {
  id: UNIT_VENTILATION_CHART_ID,
  label: "Unit CO2 and outdoor airflow (EnergyPlus run)",
  evaluate(model: ModelState, params): ChartData | { readonly reason: string } {
    const part = model.elements[String(params.unit ?? "")];
    if (part?.kind !== "part") return { reason: "Name the unit this chart shows." };
    const mark = part.mark || String(part.id);
    const saved = savedVentilation(model, part.id);
    if (saved.status === "not_simulated") return { reason: `No CO2 run is saved for ${mark}. Run EnergyPlus with ventilation settings and its results saved.` };
    const day = ventilationChartDay(saved, params.designDay);
    if (!day) return { reason: `${mark}'s saved run has no design day ${String(params.designDay ?? "")}.` };
    const co2 = params.show !== "outdoor_air";
    const metric = "settings" in model && model.settings.unitSystem === "metric";
    const flow = (v: number): number => convert(v, "m3/s", metric ? "L/s" : "cfm");
    const line = (id: string, label: string, emphasis = false): ChartSeries => ({
      id, label, ...(emphasis ? { emphasis } : {}),
      // The hour ending 15:00 is drawn at its middle.
      points: day.hours.flatMap((h) => { const v = h[id]; return v === undefined ? [] : [{ x: h.hour - 0.5, y: co2 ? v : flow(v) }]; }),
    });
    const series = ventilationSeries(co2).map(({ id, label }, i) => line(id, label, i === 0)).filter((s) => s.points.length > 0);
    if (series.length === 0) return { reason: `${mark}: ${saved.reasons[0] ?? "the run reported no values"}` };
    const all = series.flatMap((s) => s.points.map((p) => p.y));
    const y = chartAxis(all, co2 ? [100, 200, 250, 500, 1000] : [20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000]);
    return {
      title: `${mark}: ${co2 ? "CO2" : "OUTDOOR AIR"}, ${day.designDay}${saved.status === "out_of_date" ? " (OUT OF DATE)" : ""}`,
      x: { label: "Hour of the day", min: 0, max: 24, step: 3 },
      y: { label: co2 ? "CO2 (ppm)" : `Outdoor air (${metric ? "L/s" : "cfm"})`, min: 0, max: y.max, step: y.step },
      series, markers: [],
      note: `${saved.run ?? ""}. ${saved.notes[0] ?? ""}${co2 ? "" : " The need counts everyone in the run, not the code's diversity (D) or system efficiency (Ev)."}${saved.status === "out_of_date" ? " The model changed after this run." : ""}`,
    };
  },
};

const unitVentilationParamsSchema = z.strictObject({
  unit: z.string({ error: "Pick a unit" }).min(1, "Pick a unit"),
  show: z.enum(VENTILATION_CHART_SHOWS).optional(),
  designDay: z.string().min(1).optional(),
});

/**
 * Live chart-view data source (`kernel.chart_source`) for a unit's saved
 * EnergyPlus CO2 and outdoor airflow run over one design day. Reuses
 * `savedVentilation` and reports watched input IDs for sheet refresh tracking.
 */
export const UNIT_VENTILATION_CHART_SOURCE = defineChartSource({
  id: UNIT_VENTILATION_CHART_ID,
  label: "Unit CO2 and outdoor airflow (EnergyPlus run)",
  params: unitVentilationParamsSchema,
  choices: (model) =>
    elementsOfKind(model.elements, "part")
      .filter((p) => isLiveElement(p) && analysisResultOf(model.elements, p.id, UNIT_VENTILATION_ANALYSIS) !== null)
      .flatMap((p) => {
        const label = partLabelOf(model.elements, p);
        return [
          { label: `${label} — CO2`, group: "Units", params: { unit: p.id, show: "co2" as const } },
          { label: `${label} — Outdoor air`, group: "Units", params: { unit: p.id, show: "outdoor_air" as const } },
        ];
      }),
  read: (model, params) => {
    const part = model.elements[params.unit];
    if (part?.kind !== "part" || !isLiveElement(part)) {
      return { refused: "The unit this chart reads isn't in the model any more. Pick another.", reads: { ids: [params.unit] } };
    }
    const record = analysisResultOf(model.elements, part.id, UNIT_VENTILATION_ANALYSIS);
    const reads = {
      ids: [part.id, analysisResultId(part.id, UNIT_VENTILATION_ANALYSIS), ...(record?.watchedIds ?? [])],
    };
    const mark = part.mark || String(part.id);
    const saved = savedVentilation(model, part.id);
    if (saved.status === "not_simulated") {
      return { refused: `No CO2 run is saved for ${mark}. Run EnergyPlus with ventilation settings and its results saved.`, reads };
    }
    const day = ventilationChartDay(saved, params.designDay);
    if (!day) {
      return { refused: `${mark}'s saved run has no design day ${params.designDay ?? ""}.`, reads };
    }
    const co2 = params.show !== "outdoor_air";
    const seriesDefs = ventilationSeries(co2);
    interface Row { readonly hour: number; readonly value: number; readonly series: string }
    const rows: Row[] = [];
    for (const def of seriesDefs) {
      for (const h of day.hours) {
        const v = h[def.id];
        if (v !== undefined && Number.isFinite(v)) rows.push({ hour: h.hour - 0.5, value: v, series: def.label });
      }
    }
    if (rows.length === 0) {
      return { refused: `${mark}: ${saved.reasons[0] ?? "the run reported no values"}`, reads };
    }
    const columns: ChartColumn[] = [
      { id: "hour", label: "Hour of the day", unit: "h", values: { type: "quantity", kind: "time", values: Float64Array.from(rows, (r) => toSI(r.hour, "h")) } },
      co2
        ? { id: "co2", label: "CO2 (ppm)", values: { type: "quantity", kind: "dimensionless", values: Float64Array.from(rows, (r) => r.value) } }
        : { id: "airflow", label: "Outdoor air", values: { type: "quantity", kind: "flow_air", values: Float64Array.from(rows, (r) => r.value) } },
      { id: "series", label: "Series", values: { type: "text", values: rows.map((r) => r.series) } },
    ];
    const notes: string[] = [`${mark}, ${day.designDay}`];
    if (saved.notes[0]) notes.push(saved.notes[0]);
    if (!co2) notes.push("The need counts everyone in the run, not the code's diversity (D) or system efficiency (Ev).");
    return {
      rowCount: rows.length,
      rowsAre: "hours",
      elementIds: rows.map(() => part.id),
      columns,
      status: { kind: saved.status === "current" ? "saved" : "out_of_date", from: saved.run ?? record?.engine ?? "EnergyPlus" },
      notes,
      reads,
    };
  },
});
