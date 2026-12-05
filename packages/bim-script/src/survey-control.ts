import {
  SITE_ID, SITE_LINEAR_UNITS, canonicalJson, commandSchema, executeCommand, round, sha256HexOf, withUpgradePolicy,
  type Command, type SiteBenchmark, type SiteLinearUnit,
} from "@permitzip/bim-kernel";
import { measure, measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { hasSliceFeature, onWorking, onWorkingWithTouched } from "./working";
import { openSurveyControlFile, type SurveyControlFileAttachment, type SurveyControlFilePin } from "./survey-file";

export interface SurveyControlSource {
  readonly label: string;
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly linearUnit: SiteLinearUnit;
}

export type SurveyControlSpec = {
  /** Received text only. Never a URL or a file path for the kit to open. */
  readonly csv: string;
  readonly source: SurveyControlSource;
  /** One new native benchmark to review, identified by its exact CSV id. */
  readonly select: string;
} & (
  | { readonly mode?: "preview" }
  | { readonly mode: "stage"; readonly expectedReceipt: string }
);
export type SurveyControlAttachmentSpec = { readonly attachment: SurveyControlFileAttachment; readonly expectedFile: SurveyControlFilePin;
  readonly source: SurveyControlSource; readonly select: string };
export type SurveyControlFileSpec = SurveyControlAttachmentSpec & (
  | { readonly mode?: "preview" }
  | { readonly mode: "stage"; readonly expectedReceipt: string }
);

export interface SurveyControlComparison {
  readonly status: "compared" | "not_checked";
  readonly rowsRead: number;
  readonly checked: number;
  readonly missingSavedPoint: number;
  readonly incompleteSavedPoint: number;
  /** Detail is limited to 12 comparisons, in input order. The maxima cover all matches. */
  readonly rows: readonly { readonly id: string; readonly line: number; readonly horizontal: Measure; readonly vertical: Measure }[];
  readonly maxHorizontal?: Measure;
  readonly maxVerticalMagnitude?: Measure;
}

export type SurveyControlResult =
  | { readonly status: "refused"; readonly reason: string }
  | {
    readonly status: "preview" | "staged";
    readonly sourceHash: string;
    readonly source: SurveyControlSource;
    readonly receipt: string;
    readonly revision: number;
    readonly file?: SurveyControlFilePin;
    readonly selected: { readonly id: string; readonly line: number; readonly easting: Measure; readonly northing: Measure; readonly elevation: Measure };
    readonly comparisons: SurveyControlComparison;
  };
export type SurveyBenchmarkFileReadback = { readonly status: "refused"; readonly reason: string } | {
  readonly status: "verified"; readonly file: SurveyControlFilePin; readonly revision: number; readonly benchmarkId: string; readonly line: number;
};

type Point = { readonly id: string; readonly line: number; readonly eastingMm: number; readonly northingMm: number; readonly elevationMm: number };
const MAX_TEXT = 16000;
const MAX_ROWS = 128;
const MAX_DETAIL = 12;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,119}$/;
const DECIMAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

/** Deliberately narrow control-point data, not a generic spreadsheet parser. */
function readPoints(csv: string, unit: SiteLinearUnit): Point[] | string {
  if (csv.length > MAX_TEXT) return "The control-point text is too long. Give at most 16,000 characters.";
  const lines = csv.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "id,easting,northing,elevation") return "Use the header id,easting,northing,elevation.";
  const seen = new Set<string>();
  const points: Point[] = [];
  for (const [index, raw] of lines.entries()) {
    if (index === 0 || raw.trim() === "") continue;
    if (points.length >= MAX_ROWS) return "Give at most 128 control points.";
    const [id, east, north, elev, ...extra] = raw.split(",").map((s) => s.trim());
    const line = index + 1;
    if (!id || !ID.test(id) || east === undefined || north === undefined || elev === undefined || extra.length ||
        ![east, north, elev].every((cell) => DECIMAL.test(cell) && Number.isFinite(Number(cell)))) {
      return `Line ${line} needs a plain point id and exactly three decimal coordinates, with no thousands separators.`;
    }
    if (seen.has(id)) return `A point id repeats on line ${line}. Give each control point a unique id.`;
    seen.add(id);
    // Keep source precision for the residuals. The native benchmark writer
    // rounds a promoted point to storage precision separately.
    const toMm = (cell: string): number => measureIn(measure("length", Number(cell), unit), "mm");
    const point = { id, line, eastingMm: toMm(east), northingMm: toMm(north), elevationMm: toMm(elev) };
    if (![point.eastingMm, point.northingMm, point.elevationMm].every(Number.isFinite)) return `Line ${line} has coordinates outside the supported numeric range.`;
    points.push(point);
  }
  return points.length ? points : "Give at least one control point below the header.";
}

function typed(mm: number): Measure { return measure("length", mm, "mm"); }

function compare(points: readonly Point[], saved: ReadonlyMap<string, SiteBenchmark>): SurveyControlComparison {
  const detail: SurveyControlComparison["rows"][number][] = [];
  let checked = 0;
  let incompleteSavedPoint = 0;
  let missingSavedPoint = 0;
  let maxHorizontal = 0;
  let maxVerticalMagnitude = 0;
  for (const point of points) {
    const native = saved.get(point.id);
    if (!native) { missingSavedPoint++; continue; }
    if (native.eastingMm === undefined || native.northingMm === undefined ||
        ![native.eastingMm, native.northingMm, native.elevationMm].every(Number.isFinite)) {
      incompleteSavedPoint++;
      continue;
    }
    const horizontal = Math.hypot(point.eastingMm - native.eastingMm, point.northingMm - native.northingMm);
    const vertical = point.elevationMm - native.elevationMm;
    if (!Number.isFinite(horizontal) || !Number.isFinite(vertical)) { incompleteSavedPoint++; continue; }
    maxHorizontal = Math.max(maxHorizontal, horizontal);
    maxVerticalMagnitude = Math.max(maxVerticalMagnitude, Math.abs(vertical));
    checked++;
    if (detail.length < MAX_DETAIL) detail.push({ id: point.id, line: point.line, horizontal: typed(horizontal), vertical: typed(vertical) });
  }
  return {
    status: checked > 0 ? "compared" : "not_checked", rowsRead: points.length, checked, missingSavedPoint, incompleteSavedPoint, rows: detail,
    ...(checked > 0 ? { maxHorizontal: typed(maxHorizontal), maxVerticalMagnitude: typed(maxVerticalMagnitude) } : {}),
  };
}

function benchmark(point: Point, description?: string): SiteBenchmark {
  return {
    id: point.id, name: point.id, eastingMm: point.eastingMm, northingMm: point.northingMm, elevationMm: point.elevationMm,
    ...(description ? { description } : {}),
  };
}
const pinnedDescription = (source: SurveyControlSource, file: SurveyControlFilePin, line: number) =>
  `${source.label}, ${file.digest}, file bytes ${file.byteCount}, line ${line}, frame sha256:${sha256HexOf(canonicalJson(source))}.`;
function sourceOf({ label, crsCode, horizontalDatum, verticalDatum, linearUnit }: SurveyControlSource): SurveyControlSource {
  return { label: label.trim(), crsCode, horizontalDatum, verticalDatum, linearUnit };
}
const refused = (reason: string): { status: "refused"; reason: string } => ({ status: "refused", reason });

/** Verify a received control table in the saved datum, then optionally stage one native benchmark. */
export function surveyControlReceipt(ctx: ScriptContext, spec: SurveyControlSpec): SurveyControlResult {
  return reviewSurveyControl(ctx, spec);
}
function reviewSurveyControl(ctx: ScriptContext, spec: SurveyControlSpec, file?: SurveyControlFilePin): SurveyControlResult {
  return onWorking(ctx, "building.surveyControlReceipt", (model) => {
    const site = model.elements[SITE_ID];
    if (site?.kind !== "site" || !site.crs) return refused("Read the existing site and its saved CRS and datums.");
    const crs = site.crs;
    const source = sourceOf(spec.source);
    if (!source.label || source.label.length > 120 || Array.from(source.label).some((c) => c.charCodeAt(0) < 32)) return refused("Give a plain source label of 1 to 120 characters.");
    if (!SITE_LINEAR_UNITS.includes(source.linearUnit) || !crs.linearUnit) return refused("Give explicit source units (m, ft, or ftUS) and read the site's saved units.");
    if (!source.crsCode || !source.horizontalDatum || !source.verticalDatum ||
        source.crsCode !== crs.crsCode || source.horizontalDatum !== crs.horizontalDatum || source.verticalDatum !== crs.verticalDatum) {
      return refused("The source CRS and both datums must exactly match the saved site. No transformation is attempted.");
    }
    const points = readPoints(spec.csv, source.linearUnit);
    if (typeof points === "string") return refused(points);
    if (!commandSchema.safeParse({ type: "set_site_crs", crs: { benchmarks: points.map((p) => benchmark(p)) } }).success) {
      return refused("Some coordinates are outside the native site's supported benchmark range.");
    }
    const chosen = points.find((p) => p.id === spec.select);
    if (!chosen) return refused("Select one point by its exact id in the control table.");
    const prior = crs.benchmarks ?? [];
    const saved = new Map(prior.map((p) => [p.id, p]));
    if (saved.has(chosen.id)) return refused("That benchmark id is already saved. Select a new point. This does not overwrite the site.");
    const sourceHash = file?.digest ?? `sha256:${sha256HexOf(spec.csv)}`;
    const revision = Number(model.revision);
    const receipt = `sha256:${sha256HexOf(canonicalJson(file
      ? ["survey-control-file-v1", model.modelId, revision, site, file, source, chosen.id]
      : ["survey-control-v1", model.modelId, revision, site, sourceHash, source, chosen.id]))}`;
    if (spec.mode === "stage" && spec.expectedReceipt !== receipt) return refused("The source, site or selected point changed since the preview. Review a new receipt first.");
    const description = file ? pinnedDescription(source, file, chosen.line) : `${source.label}, ${sourceHash}, line ${chosen.line}.`;
    const command: Extract<Command, { type: "set_site_crs" }> = {
      type: "set_site_crs", crs: { benchmarks: [...prior, benchmark(chosen, description)] },
    };
    if (!commandSchema.safeParse(command).success) return refused("The new benchmark does not fit the native site record.");
    const preview = withUpgradePolicy((feature) => hasSliceFeature(ctx, feature), () => executeCommand(model, command));
    if (!preview.ok) return refused(preview.error.message);
    const after = preview.model.elements[SITE_ID];
    if (after?.kind !== "site" || !after.crs || preview.changedIds.length !== 1 || preview.changedIds[0] !== SITE_ID ||
        preview.removedIds.length || preview.addedConnections.length || preview.removedConnections.length) {
      return refused("The native write was not limited to the site metadata.");
    }
    const { crs: afterCrs, version: _av, authoredRev: _ar, ...afterSite } = after;
    const { crs: _c, version: _v, authoredRev: _r, ...priorSite } = site;
    const { benchmarks: afterBenchmarks, ...afterCrsFields } = afterCrs;
    const { benchmarks: _b, ...priorCrsFields } = crs;
    const candidate = afterBenchmarks?.at(-1);
    if (!candidate || candidate.id !== chosen.id || candidate.description !== description || candidate.eastingMm === undefined || candidate.northingMm === undefined ||
        candidate.eastingMm !== round(chosen.eastingMm) || candidate.northingMm !== round(chosen.northingMm) ||
        candidate.elevationMm !== round(chosen.elevationMm) ||
        canonicalJson(afterBenchmarks?.slice(0, -1)) !== canonicalJson(prior) ||
        canonicalJson(afterCrsFields) !== canonicalJson(priorCrsFields) || canonicalJson(afterSite) !== canonicalJson(priorSite)) {
      return refused("The native write would not preserve the site's frame, old benchmarks and selected coordinates.");
    }
    if (spec.mode === "stage") ctx.edit(command);
    return {
      status: spec.mode === "stage" ? "staged" : "preview", source, sourceHash, receipt, revision, ...(file ? { file } : {}),
      selected: { id: candidate.id, line: chosen.line, easting: typed(candidate.eastingMm), northing: typed(candidate.northingMm), elevation: typed(candidate.elevationMm) },
      comparisons: compare(points, saved),
    };
  });
}

/** Review or stage a benchmark from exact retained file bytes, not a pasted table. */
export function surveyControlFileReceipt(ctx: ScriptContext, input: SurveyControlFileSpec): SurveyControlResult {
  return onWorkingWithTouched(ctx, "building.surveyControlFileReceipt", (_model, touched) => {
    if (touched.length) return refused("Open the saved site revision before reviewing a survey attachment.");
    let opened: ReturnType<typeof openSurveyControlFile>;
    try { opened = openSurveyControlFile(input.attachment, input.expectedFile); }
    catch { return refused("Open the exact bounded UTF-8 survey file with its separately retained byte pin."); }
    return reviewSurveyControl(ctx, { ...input, csv: opened.csv }, opened.file);
  });
}

/** Read the saved point back against its exact retained row. Never previews or writes a replacement. */
export function verifySurveyBenchmarkFile(ctx: ScriptContext, input: SurveyControlAttachmentSpec): SurveyBenchmarkFileReadback {
  return onWorkingWithTouched(ctx, "building.verifySurveyBenchmarkFile", (model, touched) => {
    if (touched.length) return refused("Open the saved site revision before checking an attached benchmark.");
    let opened: ReturnType<typeof openSurveyControlFile>;
    try { opened = openSurveyControlFile(input.attachment, input.expectedFile); }
    catch { return refused("Open the exact bounded UTF-8 survey file with its separately retained byte pin."); }
    const source = sourceOf(input.source), site = model.elements[SITE_ID];
    const crs = site?.kind === "site" ? site.crs : undefined;
    if (!crs || crs.crsCode !== source.crsCode || crs.horizontalDatum !== source.horizontalDatum ||
      crs.verticalDatum !== source.verticalDatum || !SITE_LINEAR_UNITS.includes(source.linearUnit)) {
      return refused("The source coordinate frame and datums must exactly match the saved site.");
    }
    const points = readPoints(opened.csv, source.linearUnit);
    if (typeof points === "string") return refused(points);
    const row = points.find((point) => point.id === input.select), saved = crs.benchmarks?.find((point) => point.id === input.select);
    if (!row || !saved || saved.description !== pinnedDescription(source, opened.file, row.line) ||
      saved.eastingMm !== round(row.eastingMm) || saved.northingMm !== round(row.northingMm) || saved.elevationMm !== round(row.elevationMm)) {
      return refused("The saved benchmark does not match the retained file, source line and native coordinates.");
    }
    return { status: "verified", file: opened.file, revision: Number(model.revision), benchmarkId: saved.id, line: row.line };
  });
}
