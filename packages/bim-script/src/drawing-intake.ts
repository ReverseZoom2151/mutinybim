import { isCalibrated, sourceToModel, type DrawingUnderlay, type UnderlaySource, type Vec2 } from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import type { PlanPoint } from "./kit-building";

export type DrawingSourceUnit = "pdf_point" | "image_pixel";
export type DrawingSourcePoint = Vec2 & { readonly unit: DrawingSourceUnit };
export interface DrawingIntakeSpec {
  readonly underlay: string;
  /** Compare identifiers, not bytes or host access. */
  readonly expectedSource?: { readonly provider: string; readonly ref: string; readonly page?: number };
  /** Independent pairs picked by the person. All coordinates use the source's bottom-left, Y-up frame. */
  readonly controls?: readonly { readonly atSource: DrawingSourcePoint; readonly modelAt: PlanPoint }[];
}

export type DrawingIntakeAlignment =
  | { readonly status: "not_checked"; readonly reason: string }
  | { readonly status: "compared"; readonly controls: readonly {
    readonly atSource: DrawingSourcePoint;
    readonly mapped: PlanPoint;
    readonly expected: PlanPoint;
    /** Mapped position minus expected, with both axes in the model's frame. */
    readonly offset: PlanPoint;
    readonly distance: Measure;
  }[] };

export type DrawingIntakeEvidence = {
  readonly underlayId: string;
  readonly revision: number;
  readonly contentVersion: "not_pinned";
  readonly hostFile: "not_checked";
  readonly nativeConversion: "not_available_from_underlay";
  readonly nativeGeometryEdit: "not_available_from_underlay";
  readonly originalSourceExport: "not_available_from_underlay";
} & (
  | { readonly status: "not_checked"; readonly reason: string; readonly source?: UnderlaySource; readonly recordVersion?: number }
  | {
    readonly status: "recorded_reference";
    readonly source: UnderlaySource;
    readonly sourcePointerMatch: "matched" | "not_checked";
    readonly recordVersion: number;
    readonly levelId: string;
    readonly locked: boolean;
    readonly hidden: boolean;
    readonly placement: "locked" | "calibration_needed" | "calibrated";
    readonly calibration?: {
      readonly method: "two_points" | "stated_scale";
      readonly sourceOrigin: DrawingSourcePoint;
      readonly modelOrigin: PlanPoint;
      readonly rotation: Measure;
      readonly lengthPerSourceUnit: Measure;
    };
    readonly alignment: DrawingIntakeAlignment;
  }
);

function length(mm: number): Measure { return measure("length", mm, "mm"); }
function typedPoint(p: Vec2): PlanPoint { return { x: length(p.x), y: length(p.y) }; }
const finite = (p: Vec2): boolean => Number.isFinite(p.x) && Number.isFinite(p.y);

function sourceEvidence(u: DrawingUnderlay): UnderlaySource {
  const { format, provider, ref, page, name } = u.source;
  return { format, provider, ref, name, ...(page === undefined ? {} : { page }) };
}

/** Read one recorded 2D reference placement. Doesn't resolve or transform a file and stages no edit. */
export function drawingIntakeEvidence(ctx: ScriptContext, spec: DrawingIntakeSpec): DrawingIntakeEvidence {
  const base = {
    underlayId: spec.underlay, revision: ctx.model.revision, contentVersion: "not_pinned", hostFile: "not_checked",
    nativeConversion: "not_available_from_underlay", nativeGeometryEdit: "not_available_from_underlay", originalSourceExport: "not_available_from_underlay",
  } as const;
  const u = ctx.model.find(spec.underlay);
  if (u?.kind !== "drawing_underlay") return { ...base, status: "not_checked", reason: "Read the placed underlay record by its id." };
  const source = sourceEvidence(u);
  const known = { ...base, source, recordVersion: u.version };
  const expected = spec.expectedSource;
  if (expected && (expected.ref !== source.ref || expected.provider !== source.provider || expected.page !== source.page)) {
    return { ...known, status: "not_checked", reason: "The stored source provider, file pointer or page does not match the reviewed pointer." };
  }
  if (source.format !== "pdf" && source.format !== "image") {
    return { ...known, status: "not_checked", reason: "A CAD source record is not proof of readable CAD. This check supports the recorded placement of a host-supported PDF or image only." };
  }
  if (!source.provider.trim() || !source.ref.trim() || (source.format === "pdf" && !(Number.isInteger(source.page) && (source.page ?? 0) > 0))) {
    return { ...known, status: "not_checked", reason: "The source record is missing the provider, file pointer or required PDF page." };
  }
  if (ctx.model.find(u.levelId)?.kind !== "level") return { ...known, status: "not_checked", reason: "Read the underlay's own level before reporting placement." };
  const unit = source.format === "pdf" ? "pdf_point" : "image_pixel";
  const record = {
    ...known, status: "recorded_reference", levelId: u.levelId, sourcePointerMatch: expected ? "matched" : "not_checked",
    locked: u.locked === true, hidden: u.hidden === true,
  } as const;
  if (!isCalibrated(u)) {
    return { ...record, placement: u.locked ? "locked" : "calibration_needed", alignment: { status: "not_checked", reason: "No positive calibration is recorded for this underlay." } };
  }
  const cal = u.calibration;
  if (cal.method !== "two_points" && cal.method !== "stated_scale" || !finite(cal.sourceOrigin) || !finite(cal.modelOrigin) ||
      !Number.isFinite(cal.rotationDeg) || !Number.isFinite(cal.mmPerUnit)) {
    return { ...known, status: "not_checked", reason: "The stored calibration cannot be read as a supported finite PDF or image transform." };
  }
  const located = {
    ...record, placement: u.locked ? "locked" : "calibrated",
    calibration: {
      method: cal.method,
      sourceOrigin: { ...cal.sourceOrigin, unit },
      modelOrigin: typedPoint(cal.modelOrigin),
      rotation: measure("angle", cal.rotationDeg, "deg"),
      lengthPerSourceUnit: length(cal.mmPerUnit),
    },
  } as const;
  const checks = spec.controls ?? [];
  if (checks.length < 1 || checks.length > 16) {
    return { ...located, alignment: { status: "not_checked", reason: "Give 1 to 16 independent source and model point pairs to compare alignment." } };
  }
  const controls: Extract<DrawingIntakeAlignment, { status: "compared" }>["controls"][number][] = [];
  for (const [i, check] of checks.entries()) {
    const { atSource, modelAt } = check;
    if (atSource.unit !== unit || !finite(atSource) || modelAt.x.kind !== "length" || modelAt.y.kind !== "length") {
      return { ...located, alignment: { status: "not_checked", reason: `Control ${i + 1} needs finite ${unit} source coordinates and model lengths.` } };
    }
    const model = { x: measureIn(modelAt.x, "mm"), y: measureIn(modelAt.y, "mm") };
    const mapped = sourceToModel(cal, atSource);
    const delta = { x: mapped.x - model.x, y: mapped.y - model.y };
    const error = Math.hypot(delta.x, delta.y);
    if (!finite(model) || !finite(mapped) || !Number.isFinite(error)) {
      return { ...located, alignment: { status: "not_checked", reason: `Control ${i + 1} is outside the finite coordinate range.` } };
    }
    controls.push({ atSource: { x: atSource.x, y: atSource.y, unit }, mapped: typedPoint(mapped), expected: typedPoint(model), offset: typedPoint(delta), distance: length(error) });
  }
  return { ...located, alignment: { status: "compared", controls } };
}
