// SPDX-License-Identifier: Apache-2.0
import { ownLevelId } from "../fields/providers/level-room";
import { openingBottomOffsetMm } from "../hosting/voids";
import { wallBaseAtMm } from "../placement/wall-span";
import { SITE_ID, modelToShared, sharedToModel, siteOf, type SiteFrame, type SiteLinearUnit, type SitePoint } from "../site";
import type { BimElement, ModelState, Opening, Vec2 } from "../types";
import { registerBuiltinExportTarget, ExportTargetError, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput } from "./target-point";

/**
 * Layout points: named points a field crew stakes out with a total station or
 * a robotic layout tool, written as a point file in the site's survey system.
 *
 * Any reader can make the points (grid intersections, wall corners and wall
 * sleeves here; ceiling anchors and drill points from another reader) as
 * `LayoutPoint`s in model millimetres. One writer turns them into site
 * coordinates with the model's saved survey basis, and refuses without one.
 * It never guesses coordinates.
 *
 * Site coordinates: the shared coordinates of `site.ts` (project base point,
 * its shared coordinates, true north), then the saved combined grid scale
 * factor applied to horizontal distances from the project base point, then the
 * saved CRS linear unit. Elevations are not scaled.
 */

/** One point to stake: a name the crew reads, a code (`grid`, `wall`, `sleeve`, `anchor`...) and its model position, mm. */
export interface LayoutPoint {
  readonly name: string;
  readonly code: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** The codes the readers here give. Any short code is accepted from other readers. */
export const LAYOUT_POINT_CODES = ["grid", "wall", "sleeve", "anchor"] as const;

/** At most this many points in one file. */
export const MAX_LAYOUT_POINTS = 5000;
const NAME_RE = /^[^\r\n,"]{1,40}$/;
const CODE_RE = /^[A-Za-z0-9_-]{1,16}$/;

/** The survey basis a point file is written in, as saved on the model. */
export interface LayoutBasis {
  readonly crsCode?: string;
  readonly crsLabel?: string;
  readonly horizontalDatum?: string;
  readonly verticalDatum?: string;
  readonly linearUnit: SiteLinearUnit;
  /** Combined grid scale factor applied to horizontal distances from the project base point (1 when not saved). */
  readonly gridScaleFactor: number;
  /** Project base point, model mm. */
  readonly basePoint: SitePoint;
  /** Its saved shared coordinates, mm. */
  readonly basePointShared: { readonly eastWest: number; readonly northSouth: number; readonly elevation: number };
  /** Survey point, model mm. */
  readonly surveyPoint: SitePoint;
  readonly trueNorthDeg: number;
}

/** Where a point is on the site, in the CRS linear unit. */
export interface LayoutSiteCoordinates {
  readonly northing: number;
  readonly easting: number;
  readonly elevation: number;
}

/** Column order of the coordinates in a point file. Regions differ; the default is northing first. */
export type LayoutColumnOrder = "northing_easting" | "easting_northing";

const MM_PER_UNIT: Readonly<Record<SiteLinearUnit, number>> = { m: 1000, ft: 304.8, ftUS: 1_200_000 / 3937 };
const UNIT_WORDS: Readonly<Record<SiteLinearUnit, string>> = { m: "metres", ft: "international feet", ftUS: "US survey feet" };

/** What to set before a point file can be written. */
export const LAYOUT_BASIS_MISSING =
  "This model has no saved survey basis. Set the project base point and true north (Manage > Survey point, or set_project_origin and set_true_north) and a projected coordinate system with its code and linear unit (set_site_crs, building.setSiteCrs in a script). Nothing was written.";

/** The model's saved survey basis, or a sentence saying what is missing. */
export function layoutBasisOf(model: Pick<ModelState, "elements">): { readonly basis: LayoutBasis } | { readonly problem: string } {
  const el: BimElement | undefined = model.elements[SITE_ID];
  if (!el || el.kind !== "site") return { problem: LAYOUT_BASIS_MISSING };
  const site = siteOf(model);
  const crs = site.crs;
  if (!crs?.linearUnit || !(crs.crsCode?.trim() || crs.crsLabel?.trim())) return { problem: LAYOUT_BASIS_MISSING };
  const k = crs.gridScaleFactor ?? 1;
  if (!(Number.isFinite(k) && k > 0)) return { problem: `The saved grid scale factor (${String(k)}) can't be used. Nothing was written.` };
  return {
    basis: {
      ...(crs.crsCode?.trim() ? { crsCode: crs.crsCode.trim() } : {}),
      ...(crs.crsLabel?.trim() ? { crsLabel: crs.crsLabel.trim() } : {}),
      ...(crs.horizontalDatum ? { horizontalDatum: crs.horizontalDatum } : {}),
      ...(crs.verticalDatum ? { verticalDatum: crs.verticalDatum } : {}),
      linearUnit: crs.linearUnit,
      gridScaleFactor: k,
      basePoint: site.basePoint,
      basePointShared: site.basePointShared,
      surveyPoint: site.surveyPoint,
      trueNorthDeg: site.trueNorthDeg,
    },
  };
}

function frameOf(b: LayoutBasis): SiteFrame {
  return { basePoint: b.basePoint, basePointShared: b.basePointShared, trueNorthDeg: b.trueNorthDeg, surveyPoint: b.surveyPoint };
}

/** A model point (mm) on the site, in the basis's linear unit. */
export function layoutPointToSite(basis: LayoutBasis, p: SitePoint): LayoutSiteCoordinates {
  const s = modelToShared(frameOf(basis), p);
  const k = basis.gridScaleFactor;
  const o = basis.basePointShared;
  const u = MM_PER_UNIT[basis.linearUnit];
  return {
    easting: (o.eastWest + k * (s.eastWest - o.eastWest)) / u,
    northing: (o.northSouth + k * (s.northSouth - o.northSouth)) / u,
    elevation: s.elevation / u,
  };
}

/** The model point (mm) at site coordinates in the basis's linear unit: the inverse of `layoutPointToSite`. */
export function layoutPointFromSite(basis: LayoutBasis, c: LayoutSiteCoordinates): SitePoint {
  const k = basis.gridScaleFactor;
  const o = basis.basePointShared;
  const u = MM_PER_UNIT[basis.linearUnit];
  return sharedToModel(frameOf(basis), {
    eastWest: o.eastWest + (c.easting * u - o.eastWest) / k,
    northSouth: o.northSouth + (c.northing * u - o.northSouth) / k,
    elevation: c.elevation * u,
  });
}

/** The basis in one line, as the file's manifest records it. */
export function describeLayoutBasis(b: LayoutBasis): string {
  const crs = [b.crsCode, b.crsLabel && b.crsLabel !== b.crsCode ? b.crsLabel : undefined].filter(Boolean).join(" ");
  const u = MM_PER_UNIT[b.linearUnit];
  const f = (mm: number) => (mm / u).toFixed(3);
  return `${crs} in ${UNIT_WORDS[b.linearUnit]}${b.verticalDatum ? `, elevations ${b.verticalDatum}` : ""}; project base point E ${f(b.basePointShared.eastWest)} N ${f(b.basePointShared.northSouth)} elev ${f(b.basePointShared.elevation)}; true north ${b.trueNorthDeg}°; grid scale factor ${b.gridScaleFactor}`;
}

/** Problems with a point list, in words; empty when it can be written. */
export function layoutPointProblems(points: readonly LayoutPoint[]): string[] {
  const out: string[] = [];
  if (points.length === 0) out.push("There are no points to write.");
  if (points.length > MAX_LAYOUT_POINTS) out.push(`A point file holds at most ${MAX_LAYOUT_POINTS} points, not ${points.length}. Split it by level or area.`);
  const seen = new Set<string>();
  for (const [i, p] of points.entries()) {
    const at = `Point ${i + 1}${typeof p?.name === "string" ? ` (${JSON.stringify(p.name)})` : ""}`;
    if (!p || typeof p.name !== "string" || !NAME_RE.test(p.name.trim())) out.push(`${at} needs a name of 1 to 40 characters without commas, quotes or line breaks.`);
    if (!p || typeof p.code !== "string" || !CODE_RE.test(p.code)) out.push(`${at} needs a code of 1 to 16 letters, digits, - or _ (grid, wall, sleeve, anchor).`);
    if (!p || ![p.x, p.y, p.z].every((v) => typeof v === "number" && Number.isFinite(v))) out.push(`${at} needs a finite x, y and z in model millimetres.`);
    const key = typeof p?.name === "string" ? p.name.trim() : "";
    if (key && seen.has(key)) out.push(`${at}: the name is used twice. A crew stakes a point by its name, so each must be unique.`);
    seen.add(key);
    if (out.length >= 8) break;
  }
  return out;
}

export interface LayoutPointsCsv {
  readonly text: string;
  readonly rows: readonly (LayoutPoint & LayoutSiteCoordinates)[];
}

/** The point file: a header line, then `name, northing, easting, elevation, code` per point (or easting first), CRLF line ends. */
export function writeLayoutPointsCsv(basis: LayoutBasis, points: readonly LayoutPoint[], order: LayoutColumnOrder = "northing_easting"): LayoutPointsCsv {
  const problems = layoutPointProblems(points);
  if (problems.length) throw new ExportTargetError(`${problems.join(" ")} Nothing was written.`);
  const digits = 4;
  const n = (v: number) => {
    const s = v.toFixed(digits);
    return /^-0\.0+$/.test(s) ? s.slice(1) : s;
  };
  const rows = points.map((p) => ({ ...p, name: p.name.trim(), ...layoutPointToSite(basis, p) }));
  const head = order === "easting_northing" ? "name,easting,northing,elevation,code" : "name,northing,easting,elevation,code";
  const lines = rows.map((r) => [r.name, ...(order === "easting_northing" ? [n(r.easting), n(r.northing)] : [n(r.northing), n(r.easting)]), n(r.elevation), r.code].join(","));
  return { text: [head, ...lines].join("\r\n") + "\r\n", rows };
}

/** Read a file `writeLayoutPointsCsv` wrote back into names, codes and site coordinates. */
export function readLayoutPointsCsv(text: string): readonly ({ readonly name: string; readonly code: string } & LayoutSiteCoordinates)[] {
  const [head, ...lines] = text.split(/\r?\n/).filter((l) => l.length > 0);
  const cols = (head ?? "").split(",");
  const at = (c: string) => cols.indexOf(c);
  return lines.map((line) => {
    const v = line.split(",");
    return { name: v[at("name")] ?? "", code: v[at("code")] ?? "", northing: Number(v[at("northing")]), easting: Number(v[at("easting")]), elevation: Number(v[at("elevation")]) };
  });
}

// ---- Readers: points from the model ----

/** Which points to take from one level. */
export interface LayoutPointSelection {
  readonly levelId: string;
  /** Every crossing of two grid lines drawn on the level, named `<letter grid>-<number grid>` (A-3). */
  readonly gridIntersections?: boolean;
  /** Both ends of each named wall's axis at its base, named `<wall>-S` and `<wall>-E`. */
  readonly wallCorners?: readonly string[];
  /** The centre of every plain opening (a sleeve or cored hole) in a wall on the level, named by its mark or id. */
  readonly sleeves?: boolean;
}

export interface LayoutPointsRead {
  readonly points: readonly LayoutPoint[];
  /** What was asked for and could not be taken, in words. */
  readonly skipped: readonly string[];
}

type Elements = Readonly<Record<string, BimElement>>;
const live = (el: BimElement | undefined): el is BimElement => !!el && !(el as { deleted?: boolean }).deleted;

function crossing(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): Vec2 | null {
  const r = { x: a1.x - a0.x, y: a1.y - a0.y };
  const s = { x: b1.x - b0.x, y: b1.y - b0.y };
  const den = r.x * s.y - r.y * s.x;
  const lr = Math.hypot(r.x, r.y);
  const ls = Math.hypot(s.x, s.y);
  if (lr < 1e-6 || ls < 1e-6 || Math.abs(den) < 1e-9 * lr * ls) return null;
  const t = ((b0.x - a0.x) * s.y - (b0.y - a0.y) * s.x) / den;
  const u = ((b0.x - a0.x) * r.y - (b0.y - a0.y) * r.x) / den;
  const tol = 1; // mm past either end still counts as touching
  if (t * lr < -tol || (t - 1) * lr > tol || u * ls < -tol || (u - 1) * ls > tol) return null;
  return { x: a0.x + t * r.x, y: a0.y + t * r.y };
}

const isNumberLabel = (s: string) => /^\d/.test(s);
/** `A-3`: the lettered grid first, then the numbered one; two of a kind in label order. */
function gridPairName(a: string, b: string): string {
  if (isNumberLabel(a) !== isNumberLabel(b)) return isNumberLabel(a) ? `${b}-${a}` : `${a}-${b}`;
  return a.localeCompare(b, "en", { numeric: true }) <= 0 ? `${a}-${b}` : `${b}-${a}`;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The layout points a selection names, in a stable order: grid intersections, then wall corners, then sleeves. */
export function readLayoutPoints(model: Pick<ModelState, "elements">, sel: LayoutPointSelection): LayoutPointsRead {
  const elements = model.elements as Elements;
  const level = elements[sel.levelId];
  if (!live(level) || level.kind !== "level") return { points: [], skipped: [`${sel.levelId} is not a level.`] };
  const elevation = level.elevationMm;
  const points: LayoutPoint[] = [];
  const skipped: string[] = [];
  const onLevel = (el: BimElement) => ownLevelId(el) === sel.levelId;

  if (sel.gridIntersections) {
    const grids = Object.values(elements)
      .filter((el): el is Extract<BimElement, { kind: "grid" }> => live(el) && el.kind === "grid" && onLevel(el))
      .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }) || a.id.localeCompare(b.id));
    const named: LayoutPoint[] = [];
    grids.forEach((a, i) => {
      for (const b of grids.slice(i + 1)) {
        const at = crossing(a.start, a.end, b.start, b.end);
        if (at) named.push({ name: gridPairName(a.label.trim() || a.id, b.label.trim() || b.id), code: "grid", x: r3(at.x), y: r3(at.y), z: elevation });
      }
    });
    if (grids.length < 2) skipped.push(`Fewer than two grid lines are drawn on ${level.name}, so there are no grid intersections.`);
    points.push(...named.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true })));
  }

  for (const id of sel.wallCorners ?? []) {
    const wall = elements[id];
    if (!live(wall) || wall.kind !== "wall") {
      skipped.push(`${id} is not a wall.`);
      continue;
    }
    if (!onLevel(wall)) {
      skipped.push(`Wall ${id} is not on ${level.name}.`);
      continue;
    }
    const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    points.push({ name: `${id}-S`, code: "wall", x: r3(wall.start.x), y: r3(wall.start.y), z: r3(elevation + wallBaseAtMm(wall, 0)) });
    points.push({ name: `${id}-E`, code: "wall", x: r3(wall.end.x), y: r3(wall.end.y), z: r3(elevation + wallBaseAtMm(wall, len)) });
  }

  if (sel.sleeves) {
    const sleeves = Object.values(elements)
      .filter((el): el is Opening => live(el) && el.kind === "opening" && el.openingType === "opening")
      .filter((o) => {
        const host = elements[o.hostId];
        return live(host) && host.kind === "wall" && onLevel(host);
      })
      .sort((a, b) => (a.mark || a.id).localeCompare(b.mark || b.id, "en", { numeric: true }) || a.id.localeCompare(b.id));
    for (const o of sleeves) {
      const bottom = openingBottomOffsetMm(o, elements);
      points.push({ name: o.mark?.trim() || o.id, code: "sleeve", x: r3(o.position.x), y: r3(o.position.y), z: r3(elevation + bottom + o.height / 2) });
    }
    if (sleeves.length === 0) skipped.push(`No wall on ${level.name} has a plain opening (sleeve).`);
  }
  return { points, skipped };
}

// ---- The export target ----

function pointsOption(raw: unknown): readonly LayoutPoint[] {
  if (!Array.isArray(raw)) throw new ExportTargetError("A layout point file needs its points: documents.exportModel(ctx, { format: \"layout-points-csv\", points }) with points from documents.layoutPoints. Nothing was written.");
  return raw as readonly LayoutPoint[];
}

function orderOption(raw: unknown): LayoutColumnOrder {
  if (raw === undefined || raw === "northing_easting") return "northing_easting";
  if (raw === "easting_northing") return "easting_northing";
  throw new ExportTargetError(`Column order ${JSON.stringify(raw)} isn't known: use "northing_easting" or "easting_northing". Nothing was written.`);
}

function fileNameOf(input: ExportTargetInput): string {
  const raw = input.fileName?.trim();
  if (raw) return raw.toLowerCase().endsWith(".csv") ? raw : `${raw}.csv`;
  const stem = (input.project.number ?? input.project.name).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "layout";
  return `${stem}-layout-points.csv`;
}

/**
 * `layout-points-csv`: a plain CSV point file for total stations and layout tools,
 * `name, northing, easting, elevation, code` in the saved projected CRS and its unit.
 * Options: `points` (`LayoutPoint[]`, model mm) and `columns` (`"northing_easting"` default, or `"easting_northing"`).
 * Refuses a model with no saved survey basis, saying what to set.
 */
export const LAYOUT_POINTS_CSV_TARGET: ExportTargetDef = {
  id: "layout-points-csv",
  label: "Layout points (CSV)",
  extension: ".csv",
  mediaType: "text/csv",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const found = layoutBasisOf(input.model);
    if ("problem" in found) throw new ExportTargetError(found.problem);
    const points = pointsOption(input.options?.points);
    const order = orderOption(input.options?.columns);
    const { text, rows } = writeLayoutPointsCsv(found.basis, points, order);
    const counts: Record<string, number> = { points: rows.length };
    for (const r of rows) counts[r.code] = (counts[r.code] ?? 0) + 1;
    const byCode = Object.entries(counts).filter(([k]) => k !== "points").map(([k, v]) => `${v} ${k}`).join(", ");
    const warnings: string[] = [];
    if (!found.basis.crsCode) warnings.push("The saved coordinate system has a name but no authority code (EPSG:...). Check it with the surveyor.");
    if (!found.basis.verticalDatum) warnings.push("No vertical datum is saved; elevations are from the project base point's saved elevation.");
    return {
      bytes: new TextEncoder().encode(text),
      fileName: fileNameOf(input),
      summary: `${rows.length} layout points (${byCode}), columns name, ${order === "easting_northing" ? "easting, northing" : "northing, easting"}, elevation, code. Basis: ${describeLayoutBasis(found.basis)}.`,
      warnings,
      counts,
    };
  },
};

registerBuiltinExportTarget(LAYOUT_POINTS_CSV_TARGET);
