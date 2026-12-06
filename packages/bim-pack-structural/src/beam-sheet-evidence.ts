import { elementsOfKind, scheduleV2Paper, type ModelState } from "@permitzip/bim-kernel";
import { derivedZonesOfHost } from "@permitzip/bim-kernel/spaces";
import { defineCalc, type CalcOutput } from "@permitzip/bim-pack/runtime";
import { to } from "@permitzip/bim-units";
import { z } from "zod";
import { frameOf } from "./frame";
import { liveLoadRate } from "./live-loads";
import { structuralLoadPath } from "./load-path";
import { TRIBUTARY_RULE_ID } from "./tributary-zone";

const name = z.string().trim().min(1).max(200);
const input = z.strictObject({
  beam_id: name,
  sheet_id: name,
  schedule_view_id: name,
  expected_base_revision: z.number().int().nonnegative(),
});
const requiredPaths = ["max_live_deflection", "live_deflection_ratio", "max_deflection", "deflection_ratio"] as const;
type Input = z.output<typeof input>;
type Output = CalcOutput<ReturnType<typeof gather> | null>;

function gather(i: Input, model: ModelState) {
  const beam = model.elements[i.beam_id];
  if (beam?.kind !== "beam") throw new Error("The requested beam is not on this model.");
  const sheet = model.elements[i.sheet_id];
  if (sheet?.kind !== "sheet" || sheet.deleted) throw new Error("The requested sheet is not on this model.");
  const view = model.elements[i.schedule_view_id];
  if (view?.kind !== "view" || view.deleted || view.viewType !== "schedule")
    throw new Error("The requested view is not a native schedule.");
  const def = view.props?.scheduleV2;
  if (!def || def.presentation.kind !== "list" || def.itemize !== true)
    throw new Error("The evidence needs a native itemized schedule view.");
  const placed = elementsOfKind(model.elements, "viewport").filter((vp) => !vp.deleted && vp.sheetId === sheet.id && vp.viewId === view.id);
  const viewport = placed[0];
  if (!viewport || placed.length !== 1) throw new Error("The requested schedule must be placed exactly once on the selected sheet.");

  const paper = scheduleV2Paper(model, def);
  if (paper.kind !== "list") throw new Error("The selected view did not produce a list on paper.");
  const evaluated = paper.table.evaluated;
  const matchingRows = evaluated.elementIds.flatMap((ids, index) => ids.length === 1 && ids[0] === beam.id ? [index] : []);
  if (matchingRows.length !== 1) throw new Error("The selected schedule does not print exactly one row for that beam.");
  const row = matchingRows[0]!;
  const displayed = requiredPaths.map((path) => {
    const matches = def.columns.filter((col) => col.kind === "field" && col.path === path);
    const id = matches.length === 1 ? matches[0]?.id : undefined;
    const col = id ? paper.columnIds?.indexOf(id) ?? -1 : -1;
    if (col < 0) throw new Error(`The selected sheet does not print one direct ${path} field.`);
    return { path, columnId: id!, printedHeading: evaluated.headings[col] ?? "", printedText: evaluated.rows[row]?.[col] ?? "" };
  });

  const solved = structuralLoadPath(model);
  const load = solved.beams.find((item) => item.id === beam.id);
  const frame = frameOf(model);
  if (!load) throw new Error("This beam has no readable structural load-path row.");
  const deckIds = [...new Set(derivedZonesOfHost(model, beam, TRIBUTARY_RULE_ID).map((region) => region.clearanceId))].sort();
  const deckInputs = deckIds.map((deckId) => {
    const useId = frame.decks.find((d) => d.id === deckId)?.useId ?? null;
    const rate = useId === null ? null : liveLoadRate(useId);
    return {
      elementId: deckId,
      useId,
      ratePa: rate ? to(rate.value, "Pa") : null,
      status: rate ? "modeled_rate" as const : useId === null ? "missing_use" as const : "missing_rate" as const,
    };
  });
  return {
    modelId: model.modelId,
    baseRevision: Number(model.revision),
    contentBasis: "model_read_for_this_run" as const,
    sheet: { id: sheet.id, number: sheet.number, viewId: view.id, viewportId: viewport.id, row: row + 1, displayed },
    beam: {
      id: beam.id,
      spanMm: to(load.span, "mm"),
      uniformDeadNPerM: to(load.uniformDead, "N/m"),
      uniformLiveNPerM: to(load.uniformLive, "N/m"),
      startColumnId: load.startColumnId,
      endColumnId: load.endColumnId,
      pointLoads: load.pointLoads.map((p) => ({ label: p.from, loadN: to(p.load, "N"), stationMm: to(p.at, "mm") })),
      unsupportedEnds: solved.unsupportedBeamEnds.filter((item) => item.beamId === beam.id).map((item) => item.end),
      liveDeflectionMm: load.maxLiveDeflection === undefined ? null : to(load.maxLiveDeflection, "mm"),
      totalDeflectionMm: load.maxDeflection === undefined ? null : to(load.maxDeflection, "mm"),
      deckInputs,
    },
    method: { loadCase: "modeled_service_gravity_unfactored", elasticBasis: "simply_supported_bending", deadLoadBasis: "beam_self_weight_only",
      evaluatedCriteria: [] as readonly string[], professionalReview: "not_recorded" },
  };
}

function unavailable(message: string): Output {
  return { values: [], steps: [], issues: [{ severity: "error", message, cite: [] }], detail: null };
}

export const BEAM_SHEET_EVIDENCE_CALC = defineCalc({
  id: "struct.beam_sheet_evidence",
  version: "1",
  domain: "struct",
  title: "Beam evidence on a native sheet",
  summary: "Pin one native beam row to its model read and exact sheet display, report the existing service-level loads and missing inputs, and record no design check or licensed approval.",
  codeFamily: null,
  needsModel: true,
  // Schedules can use filters and related fields from any kind. Do not label
  // an incomplete slice as a model revision even if the beam itself is present.
  input,
  example: { beam_id: "bm-l2-b4", sheet_id: "sheet-s301", schedule_view_id: "view-sched-beams", expected_base_revision: 1852 },
  run(i, { model }): Output {
    if (!model) return unavailable("A model is needed for beam sheet evidence.");
    if (Number(model.revision) !== i.expected_base_revision)
      return unavailable("The model revision changed. Reopen the sheet and review the current revision.");
    let detail: ReturnType<typeof gather>;
    try { detail = gather(i, model); }
    catch (error) { return unavailable(error instanceof Error ? error.message : "The evidence could not be read."); }
    const issues: Output["issues"][number][] = [];
    for (const deck of detail.beam.deckInputs) {
      if (deck.status === "missing_use")
        issues.push({ severity: "warning", message: "A tributary deck has no declared use. Live deflection is unavailable and any total shown uses known loads only.", elementIds: [detail.beam.id, deck.elementId], cite: [] });
      if (deck.status === "missing_rate")
        issues.push({ severity: "warning", message: "A tributary deck use has no modeled rate. Live deflection is unavailable and any total shown uses known loads only.", elementIds: [detail.beam.id, deck.elementId], cite: [] });
    }
    if (detail.beam.totalDeflectionMm === null && detail.beam.liveDeflectionMm === null)
      issues.push({ severity: "warning", message: "No deflection result is available from the modeled inputs.", elementIds: [detail.beam.id], cite: [] });
    if (detail.beam.unsupportedEnds.length > 0)
      issues.push({ severity: "warning", message: "The gravity load path did not find a column bearing at every beam end.", elementIds: [detail.beam.id], cite: [] });
    return {
      values: [
        { key: "span", label: "Beam span", unit: "mm", value: detail.beam.spanMm, cite: [] },
        { key: "live_deflection", label: "Modeled live deflection", unit: "mm", value: detail.beam.liveDeflectionMm, cite: [] },
        { key: "total_deflection", label: "Modeled total deflection", unit: "mm", value: detail.beam.totalDeflectionMm, cite: [] },
      ],
      steps: [],
      issues,
      detail,
    };
  },
});
