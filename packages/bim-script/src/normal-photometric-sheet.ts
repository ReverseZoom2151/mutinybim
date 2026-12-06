import {
  buildSheetSceneFor, canonicalJson, evaluateFormSchedule, formScheduleRow, frameForViewport, resolveViewProps, sha256HexOf,
  sheetViewports, viewGraphicsRowByKey, type ModelState, type ViewFrame,
} from "@permitzip/bim-kernel";
import type { ScriptContext } from "./context";
import { onWorkingWithTouched, pinSavedRead, sliceOf } from "./working";

export interface NormalPhotometricSheetSpec {
  readonly modelId: string;
  readonly revision: number;
  readonly sheetId: string;
  readonly planViewId: string;
  readonly scheduleViewId: string;
  /** Attach a bounded sheet image through the existing renderer. No print or issuance. */
  readonly preview?: boolean;
}

const digest = (v: unknown) => "sha256:" + sha256HexOf(canonicalJson(v));
const unavailable = (reason: string) => ({ status: "unavailable" as const, reason });
const bounds = (f: ViewFrame) => ({
  xMm: f.center.x - f.size.x / 2, yMm: f.center.y - f.size.y / 2, widthMm: f.size.x, heightMm: f.size.y,
});

function readNormalPhotometricSheet(model: ModelState, spec: NormalPhotometricSheetSpec) {
  if (model.modelId !== spec.modelId || model.revision !== spec.revision) return unavailable("Read the exact saved model copy and revision again.");
  const sheet = model.elements[spec.sheetId];
  if (sheet?.kind !== "sheet" || sheet.deleted) return unavailable("Read the exact live sheet, not its number or title.");
  const viewports = sheetViewports(model, sheet);
  if (viewports.length > 12) return unavailable("Use a focused review sheet with at most twelve live viewports.");
  const plans = viewports.filter((row) => row.view.id === spec.planViewId);
  const schedules = viewports.filter((row) => row.view.id === spec.scheduleViewId);
  const plan = plans[0], schedule = schedules[0];
  if (!plan || !schedule || plans.length !== 1 || schedules.length !== 1) return unavailable("Place each exact review view once on the selected sheet.");
  const props = resolveViewProps(model.elements, plan.view).props;
  const definition = resolveViewProps(model.elements, schedule.view).props.formSchedule;
  const lighting = props.photometrics;
  if ((plan.view.viewType !== "floor_plan" && plan.view.viewType !== "ceiling_plan") || lighting?.photometricsMode !== "normal" ||
        schedule.view.viewType !== "schedule" || definition?.kind !== "photometric_summary") {
    return unavailable("Use a plan with normal photometrics and a live Photometric summary form schedule.");
  }
  if (!viewGraphicsRowByKey("photometrics") || !formScheduleRow(definition.kind)) return unavailable("Load the electrical add-on in this saved model first.");

  const form = evaluateFormSchedule(model, definition);
  const drawOptions = { projectName: model.modelId || "Building Model", projectNumber: "", firmName: "", includeMarkups: false };
  const scene = buildSheetSceneFor(model, sheet.id, drawOptions);
  // Detached effective props give the control the same resolved plan, except
  // for the one overlay switch. Neither render writes to the model.
  const offView = { ...plan.view, props: { ...props, viewTemplateId: undefined, photometrics: { ...lighting, photometricsMode: "off" as const } } };
  const withoutOverlay = buildSheetSceneFor({ ...model, elements: { ...model.elements, [offView.id]: offView } }, sheet.id, drawOptions);
  const sceneDigest = digest(scene);
  const controlSceneDigest = digest(withoutOverlay);
  const planBox = bounds(frameForViewport(model, plan.viewport, plan.view));
  const scheduleBox = bounds(frameForViewport(model, schedule.viewport, schedule.view));
  const inside = (b: ReturnType<typeof bounds>) => b.widthMm > 0 && b.heightMm > 0 &&
    b.xMm >= 0 && b.yMm >= 0 && b.xMm + b.widthMm <= scene.paper.x && b.yMm + b.heightMm <= scene.paper.y;
  const overlap = planBox.xMm < scheduleBox.xMm + scheduleBox.widthMm && scheduleBox.xMm < planBox.xMm + planBox.widthMm &&
    planBox.yMm < scheduleBox.yMm + scheduleBox.heightMm && scheduleBox.yMm < planBox.yMm + planBox.heightMm;
  const issues = [
    ...(sceneDigest === controlSceneDigest ? ["No visible sheet change was found for the plan overlay."] : []),
    ...(!form.grid.rows.length || form.problem ? ["The live summary schedule does not provide reviewed rows."] : []),
    ...(!inside(planBox) || !inside(scheduleBox) ? ["At least one viewport is not wholly on the physical sheet."] : []),
    ...(overlap ? ["The lighting plan and schedule viewports overlap."] : []),
  ];
  return {
    status: issues.length ? "review_needed" as const : "reviewed" as const, issues,
    modelId: model.modelId, revision: model.revision,
    sheet: { id: sheet.id, version: sheet.version, widthMm: scene.paper.x, heightMm: scene.paper.y, sceneDigest },
    plan: { id: plan.view.id, version: plan.view.version, viewportId: plan.viewport.id, paperBox: planBox,
      gridSpacingFt: lighting.gridSpacingFt ?? 2, workplaneHeightIn: lighting.workplaneHeightIn ?? null,
      scope: "plan_level_and_paper_crop", level: props.level ?? null, controlSceneDigest },
    schedule: { id: schedule.view.id, version: schedule.view.version, viewportId: schedule.viewport.id, paperBox: scheduleBox,
      scope: "live_form_model_rows", rowCount: form.grid.rows.length, rowsDigest: digest(form.grid),
      rowModelIds: form.grid.rowIds.slice(0, 8), illuminanceUnit: "fc" },
    notEvaluated: ["equality_of_plan_and_schedule_calc_bases", "electrical_compliance", "raster_or_print_file_hash"] as const,
    artifact: null,
  };
}

/** A read-only native scene and form evidence receipt. Optional PNG preview is a separate host output. */
export function reviewNormalPhotometricSheet(ctx: ScriptContext, spec: NormalPhotometricSheetSpec) {
  if (!sliceOf(ctx)?.complete) return unavailable("Load the complete saved model before reviewing the sheet and live schedule.");
  const receipt = onWorkingWithTouched(ctx, "electrical.reviewNormalPhotometricSheet", (model, touched) => touched.length ?
    unavailable("Save or discard the working edits before reviewing the lighting sheet.") : readNormalPhotometricSheet(model, spec));
  if (receipt.status === "unavailable") return receipt;
  if (!pinSavedRead(ctx)) return unavailable("Save or discard the working edits before reviewing the lighting sheet.");
  if (receipt.status !== "reviewed" || !spec.preview) return receipt;
  const preview = { kind: "sheet", label: "Normal lighting review — " + receipt.sheet.id,
    targetId: receipt.sheet.id, includeMarkups: false, maxPx: 1600 } as const;
  ctx.render(preview);
  return { ...receipt, artifact: { status: "preview_requested", targetId: preview.targetId, kind: "sheet_png_preview", maxPx: preview.maxPx } as const };
}
