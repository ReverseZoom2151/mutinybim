import { SITE_ID, SITE_LINEAR_UNITS, commandSchema, type SiteLinearUnit } from "@permitzip/bim-kernel";
import { measure, measureIn } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { MAX_SCRIPT_REPORT_BYTES, jsonBytes } from "./output";
import { sliceOf } from "./working";

export interface BenchmarkSetOutSpec {
  /** Exact revision reviewed in the host-supplied snapshot. */
  readonly revision: number;
  /** Exact benchmark ids, not display names. Output preserves this order. */
  readonly benchmarks: readonly string[];
  readonly crsCode: string;
  readonly horizontalDatum: string;
  readonly verticalDatum: string;
  readonly unit: SiteLinearUnit;
}

export type BenchmarkSetOutCsv =
  | { readonly status: "not_checked"; readonly reason: string; readonly revision?: number }
  | {
    readonly status: "ready";
    readonly scope: "saved_site_benchmarks";
    readonly modelId: string;
    readonly revision: number;
    readonly siteVersion: number;
    readonly unit: SiteLinearUnit;
    readonly selected: readonly string[];
    readonly csv: string;
  };

const MAX_SELECTION = 32;
const HEADER = ["benchmark_id", "easting", "northing", "elevation", "coordinate_unit", "crs", "horizontal_datum", "vertical_datum", "model_id", "revision", "site_version"];

/** Retain exact text. Refuse when a field would be read as a spreadsheet
 * formula or could split a point across lines in a field tool. */
function plain(value: string): boolean {
  const clean = value.trimStart();
  return clean.length > 0 && !/^[=+@-]/u.test(clean) && !Array.from(value).some((c) => c.charCodeAt(0) < 32);
}

function cell(value: string): string {
  return /[",]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Nine decimal places are finer than the stored 0.001 mm in every offered unit. */
function coordinate(mm: number, unit: SiteLinearUnit): string {
  const value = measureIn(measure("length", mm, "mm"), unit);
  return value.toFixed(9).replace(/\.?0+$/u, "");
}

/** Export exactly what the authorized input snapshot contains, not the script's working copy. */
export function benchmarkSetOutCsv(ctx: ScriptContext, spec: BenchmarkSetOutSpec): BenchmarkSetOutCsv {
  const slice = sliceOf(ctx);
  if (!slice) return { status: "not_checked", reason: "There is no authorized model snapshot for this script." };
  const refuse = (reason: string): BenchmarkSetOutCsv => ({ status: "not_checked", revision: slice.revision, reason });
  if (spec.revision !== slice.revision) return refuse("The requested revision is not the authorized input revision. Read and select the intended revision again.");
  if (!SITE_LINEAR_UNITS.includes(spec.unit)) return refuse("Give the output unit explicitly as m, ft or ftUS.");
  if (spec.benchmarks.length < 1 || spec.benchmarks.length > MAX_SELECTION || new Set(spec.benchmarks).size !== spec.benchmarks.length) {
    return refuse("Select 1 to 32 distinct saved benchmark ids.");
  }
  const site = slice.elements[SITE_ID];
  if (site?.kind !== "site" || !site.crs) return refuse("Read the saved site with its named CRS and datums in the input snapshot.");
  const crs = site.crs;
  if (!crs.crsCode || !crs.horizontalDatum || !crs.verticalDatum ||
      crs.crsCode !== spec.crsCode || crs.horizontalDatum !== spec.horizontalDatum || crs.verticalDatum !== spec.verticalDatum) {
    return refuse("The requested CRS and both datums must exactly match the saved site. No transformation is attempted.");
  }
  const basis = [crs.crsCode, crs.horizontalDatum, crs.verticalDatum, slice.modelId];
  if (!basis.every(plain)) return refuse("The saved coordinate frame or model id contains text that cannot be carried safely in this set-out CSV.");
  const saved = crs.benchmarks ?? [];
  const byId = new Map(saved.map((b) => [b.id, b]));
  if (byId.size !== saved.length) return refuse("The site's saved benchmark ids are not unique.");
  const rows = [HEADER.join(",")];
  for (const id of spec.benchmarks) {
    const found = byId.get(id);
    if (!found) return refuse("At least one selected benchmark is not saved in this input snapshot.");
    if (!plain(id)) return refuse("A saved benchmark id contains text that cannot be carried safely in this set-out CSV.");
    const { eastingMm, northingMm, elevationMm } = found;
    if (eastingMm === undefined || northingMm === undefined || ![eastingMm, northingMm, elevationMm].every(Number.isFinite)) {
      return refuse(`Benchmark ${id} does not have all three saved coordinates. No partial CSV was produced.`);
    }
    if (!commandSchema.safeParse({ type: "set_site_crs", crs: { benchmarks: [found] } }).success) {
      return refuse(`Benchmark ${id} does not read as a supported native benchmark. No partial CSV was produced.`);
    }
    const coords = [eastingMm, northingMm, elevationMm].map((mm) => coordinate(mm, spec.unit));
    rows.push([id, ...coords, spec.unit, ...basis, String(slice.revision), String(site.version)].map(cell).join(","));
  }
  const result = {
    status: "ready", scope: "saved_site_benchmarks", modelId: slice.modelId, revision: slice.revision,
    siteVersion: site.version, unit: spec.unit, selected: [...spec.benchmarks], csv: rows.join("\n") + "\n",
  } as const;
  if (jsonBytes(result) > MAX_SCRIPT_REPORT_BYTES - 1024) return refuse("This CSV is too large for one script report. Select a smaller set.");
  return result;
}
