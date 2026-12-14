/**
 * OP-2: the rating table record. Lint has no firm or project library, so the rule reads only rating tables
 * saved in the model as catalog records; firm vs project comes from each record's `scope`, and which one applies
 * is `pickTable`'s rule. The add-on ships no numbers of its own and never falls back to any.
 */
import type { BimElement, CatalogEntryTypeRow } from "@permitzip/bim-kernel";
import { lookupTableProblems, lookupTableSchema } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { RATING_TABLE_DOOR_COLUMN, RATING_TABLE_LITE_COLUMN, RATING_TABLE_PREFIX, RATING_TABLE_SLOT, RATING_TABLE_TYPE, RATING_TABLE_WALL_COLUMN } from "./ids";
import { pickTable, type TablePick } from "./table-pick";
import { riseKelvin, areaUnitOf, cellProblem, conversionProblem, hoursPer, missingColumns, squareMetresPer, toSquareMetres, unitProblems } from "./units";

const AREA_WORDS = "an area (m2, mm2, ft2, in2 or another area bim-units knows)";

export const RATING_TABLE_SCHEMA = lookupTableSchema
  .extend({
    type: z.literal(RATING_TABLE_TYPE),
    id: z.string().trim().min(1).max(80),
    slot: z.literal(RATING_TABLE_SLOT),
    scope: z.enum(["project", "firm"]).default("project"),
  })
  .strict()
  .superRefine((t, ctx) => {
    for (const message of lookupTableProblems(t)) ctx.addIssue({ code: "custom", message });
    for (const message of missingColumns(t.columns, [RATING_TABLE_WALL_COLUMN, RATING_TABLE_DOOR_COLUMN])) ctx.addIssue({ code: "custom", message });
    for (const message of unitProblems(t.columns, [RATING_TABLE_WALL_COLUMN, RATING_TABLE_DOOR_COLUMN], hoursPer, "hours or minutes")) ctx.addIssue({ code: "custom", message });
    // Batch 10: a text wall rating would never match, and the check would say there's no row. Batch 13 (P5 F8): every
    // row's minimum door rating too, not only the rows a wall matches, so a bad cell can't wait for a wall to reach it.
    const cells = [
      cellProblem(t.columns, t.rows, RATING_TABLE_WALL_COLUMN, "the wall rating must be a number of 0 or more"),
      cellProblem(t.columns, t.rows, RATING_TABLE_DOOR_COLUMN, "the minimum door rating must be a number of 0 or more"),
    ];
    for (const message of cells) if (message !== null) ctx.addIssue({ code: "custom", message });
    // Idea 326: the optional lite column, when the table has one: an area, every row a number of 0 or more.
    for (const message of unitProblems(t.columns, [RATING_TABLE_LITE_COLUMN], squareMetresPer, AREA_WORDS)) ctx.addIssue({ code: "custom", message });
    for (const key of ["required_glazing_type", "exit_required_glazing_type"]) {
      const col = t.columns.findIndex(c => c.key === key);
      if (col < 0) continue;
      if (t.columns[col]!.unit) ctx.addIssue({ code: "custom", message: `column ${key} must have no unit` });
      const row = t.rows.findIndex(r => typeof r[col] !== "string" || !(r[col] as string).trim() || (r[col] as string).trim().length > 80);
      if (row >= 0) ctx.addIssue({ code: "custom", message: `column ${key}, row ${row + 1}: supply a glazing designation of 1–80 characters` });
    }
    for (const key of ["max_temperature_rise", "exit_max_temperature_rise", "exit_max_lite_area"]) {
      const area = key === "exit_max_lite_area";
      const convert = area ? toSquareMetres : riseKelvin;
      const words = area ? AREA_WORDS : "a temperature difference";
      for (const message of [
        ...unitProblems(t.columns, [key], u => convert(1, u), words),
        cellProblem(t.columns, t.rows, key, "expected a number of 0 or more"),
        conversionProblem(t.columns, t.rows, key, convert, area ? "square metres" : "kelvins"),
      ]) if (message !== null) ctx.addIssue({ code: "custom", message });
    }
    const lite = [
      cellProblem(t.columns, t.rows, RATING_TABLE_LITE_COLUMN, "the largest vision lite area must be an area of 0 or more"),
      conversionProblem(t.columns, t.rows, RATING_TABLE_LITE_COLUMN, toSquareMetres, "square metres"),
    ];
    for (const message of lite) if (message !== null) ctx.addIssue({ code: "custom", message });
  });

export type RatingTableEntry = z.infer<typeof RATING_TABLE_SCHEMA>;

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    "openings.rating_table": RatingTableEntry;
  }
}

export const RATING_TABLE_ROW: CatalogEntryTypeRow = {
  type: RATING_TABLE_TYPE,
  idPrefix: RATING_TABLE_PREFIX,
  label: "Rating table",
  schema: RATING_TABLE_SCHEMA,
  nameOf: (entry) => {
    const v = Reflect.get(entry, "id");
    return typeof v === "string" ? v : "";
  },
};

export const RATING_TABLE_ROWS: readonly CatalogEntryTypeRow[] = [RATING_TABLE_ROW];

export type TableLookup =
  | { readonly s: "none" }
  | { readonly s: "off_stage"; readonly stage: string; readonly saved: number }
  | { readonly s: "stage_unreadable" }
  | { readonly s: "duplicates"; readonly scope: "project" | "firm"; readonly ids: readonly string[] }
  | { readonly s: "bad"; readonly name: string; readonly problem: string }
  | { readonly s: "no_row"; readonly name: string }
  | { readonly s: "ok"; readonly name: string; readonly minHours: number; readonly recordId: string };

type Elements = Readonly<Record<string, BimElement>>;

/** The table pick per model state (keyed by the elements record, so severity overrides share it). */
const pickCache = new WeakMap<Elements, TablePick<RatingTableEntry>>();

const SAME = 1e-6;

const conflicts = new WeakMap<RatingTableEntry, number | null>();

/**
 * The smallest wall rating, in hours, at which two rows disagree: their wall ratings within the tolerance and their
 * minimums more than it apart (the same test as a door's own rows, F3). Null when every group agrees. Cells that don't
 * read are the schema's to refuse; they are passed over here. Kept per table, so a lint pass sorts each table once.
 */
function conflictOf(table: RatingTableEntry, wi: number, di: number, wallPer: number, doorPer: number): number | null {
  const known = conflicts.get(table);
  if (known !== undefined) return known;
  const rows: [number, number][] = [];
  for (const row of table.rows) {
    const w = row[wi];
    const d = row[di];
    if (typeof w === "number" && Number.isFinite(w) && typeof d === "number" && Number.isFinite(d)) rows.push([w * wallPer, d * doorPer]);
  }
  rows.sort((a, b) => a[0] - b[0]);
  let at: number | null = null;
  for (let i = 0; i < rows.length && at === null; i++) {
    for (let j = i + 1; j < rows.length && rows[j]![0] - rows[i]![0] <= SAME; j++) {
      if (Math.abs(rows[j]![1] - rows[i]![1]) > SAME) {
        at = rows[i]![0];
        break;
      }
    }
  }
  const out = at === null ? null : Number(at.toPrecision(12));
  conflicts.set(table, out);
  return out;
}

/** The minimum door rating, in hours, the one applicable table gives a wall of `wallHours`. */
export function minDoorRating(elements: Elements, wallHours: number): TableLookup {
  const pick = pickTable(elements, RATING_TABLE_TYPE, RATING_TABLE_SCHEMA, pickCache);
  if (pick.s === "none") return { s: "none" };
  if (pick.s === "off_stage" || pick.s === "stage_unreadable") return pick;
  if (pick.s === "duplicates") return { s: "duplicates", scope: pick.scope, ids: pick.ids };
  if (pick.s === "unreadable") return { s: "bad", name: pick.name, problem: pick.problem };
  const table = pick.table;
  const problems = lookupTableProblems(table);
  if (problems.length > 0) return { s: "bad", name: table.name, problem: problems[0]! };
  const wi = table.columns.findIndex((c) => c.key === RATING_TABLE_WALL_COLUMN);
  const di = table.columns.findIndex((c) => c.key === RATING_TABLE_DOOR_COLUMN);
  if (wi < 0) return { s: "bad", name: table.name, problem: `no ${RATING_TABLE_WALL_COLUMN} column` };
  if (di < 0) return { s: "bad", name: table.name, problem: `no ${RATING_TABLE_DOOR_COLUMN} column` };
  // Cells are in their column's unit (hours unless it says minutes); compare in hours.
  const wallPer = hoursPer(table.columns[wi]!.unit);
  const doorPer = hoursPer(table.columns[di]!.unit);
  if (wallPer === null || doorPer === null) return { s: "bad", name: table.name, problem: unitProblems(table.columns, [RATING_TABLE_WALL_COLUMN, RATING_TABLE_DOOR_COLUMN], hoursPer, "hours or minutes")[0]! };
  // Batch 14 (Dot's batch 13 check, F8): rows for one wall rating must agree anywhere in the table, not only for the wall
  // this door is in, so a table that contradicts itself stops the check for every door; the smallest such wall is named.
  const conflict = conflictOf(table, wi, di, wallPer, doorPer);
  if (conflict !== null) return { s: "bad", name: table.name, problem: `rows for a ${conflict} h wall disagree` };
  const mins: unknown[] = [];
  for (const row of table.rows) {
    const w = row[wi];
    if (typeof w === "number" && Math.abs(w * wallPer - wallHours) <= SAME) mins.push(typeof row[di] === "number" ? (row[di] as number) * doorPer : row[di]);
  }
  if (mins.length === 0) return { s: "no_row", name: table.name };
  // Batch 13 (P5 F3): order doesn't matter. Every matching minimum must read, they agree when the largest is within the
  // tolerance of the smallest, and the requirement is the largest. Comparing each to the first row's let reordering
  // the same rows change "rows disagree", the requirement, or the verdict. The schema refuses a bad cell first; this
  // guard reads a record stored past it.
  if (mins.some((m) => typeof m !== "number" || !Number.isFinite(m) || m < 0)) return { s: "bad", name: table.name, problem: `the minimum door rating for a ${wallHours} h wall isn't a number` };
  const nums = mins as number[];
  const most = Math.max(...nums);
  if (most - Math.min(...nums) > SAME) return { s: "bad", name: table.name, problem: `rows for a ${wallHours} h wall disagree` };
  return { s: "ok", name: table.name, minHours: most, recordId: pick.recordId };
}

/** Use only the same stage, scope and wall row as the primary rating check. */
export function glazingCriteria(elements: Elements, wallHours: number) {
  const pick = pickTable(elements, RATING_TABLE_TYPE, RATING_TABLE_SCHEMA, pickCache);
  if (pick.s !== "ok" || minDoorRating(elements, wallHours).s !== "ok") return null;
  const { columns, rows } = pick.table;
  const wi = columns.findIndex(c => c.key === RATING_TABLE_WALL_COLUMN);
  const factor = hoursPer(columns[wi]!.unit)!;
  const matching = rows.filter(r => Math.abs(Number(r[wi]) * factor - wallHours) <= SAME);
  function criterion(key: string) {
    const i = columns.findIndex(c => c.key === key);
    if (i < 0) return undefined;
    const values = matching.map(r => {
      if (key.endsWith("glazing_type")) return String(r[i]).trim();
      const convert = key.endsWith("lite_area") ? toSquareMetres : riseKelvin;
      return convert(Number(r[i]), columns[i]!.unit);
    });
    return new Set(values).size === 1 ? values[0] : null;
  }
  return { criterion, recordId: pick.recordId, name: pick.table.name };
}

export type LiteLimit =
  /** The rating check itself can't run, or finds no row: `openings.rating_not_checked` says why. */
  | { readonly s: "no_rating" }
  /** The table has no lite column: it sets no lite limit. */
  | { readonly s: "no_column"; readonly name: string; readonly recordId: string }
  | { readonly s: "bad"; readonly name: string; readonly problem: string; readonly recordId: string }
  | { readonly s: "ok"; readonly name: string; readonly maxM2: number; readonly recordId: string };

/**
 * Idea 326: the largest vision lite area, in square metres, the applicable rating table allows a door in a wall of
 * `wallHours`, from its optional `max_lite_area` column. It reads the table only where the rating check reads it (the
 * same pick, the same rows), so a table the rating check can't use gives `no_rating`. Rows for the wall must agree on
 * the limit; a cell or unit that doesn't read stops it. The add-on ships no limit and never falls back to one.
 */
export function maxLiteArea(elements: Elements, wallHours: number): LiteLimit {
  const rating = minDoorRating(elements, wallHours);
  if (rating.s !== "ok") return { s: "no_rating" };
  const pick = pickTable(elements, RATING_TABLE_TYPE, RATING_TABLE_SCHEMA, pickCache);
  if (pick.s !== "ok") return { s: "no_rating" };
  const table = pick.table;
  const name = table.name;
  const recordId = pick.recordId;
  const li = table.columns.findIndex((c) => c.key === RATING_TABLE_LITE_COLUMN);
  if (li < 0) return { s: "no_column", name, recordId };
  const unit = table.columns[li]!.unit;
  if (areaUnitOf(unit) === null) return { s: "bad", name, recordId, problem: unitProblems(table.columns, [RATING_TABLE_LITE_COLUMN], squareMetresPer, AREA_WORDS)[0]! };
  const wi = table.columns.findIndex((c) => c.key === RATING_TABLE_WALL_COLUMN);
  const wallPer = hoursPer(table.columns[wi]!.unit)!;
  const limits: number[] = [];
  for (const row of table.rows) {
    const w = row[wi];
    if (typeof w !== "number" || Math.abs(w * wallPer - wallHours) > SAME) continue;
    const v = row[li];
    // The schema refuses a bad cell when the table is saved; this guard reads a record stored past it.
    const m2 = typeof v === "number" && Number.isFinite(v) && v >= 0 ? toSquareMetres(v, unit) : null;
    if (m2 === null || !Number.isFinite(m2)) return { s: "bad", name, recordId, problem: `the largest vision lite area for a ${wallHours} h wall isn't an area of 0 or more` };
    limits.push(m2);
  }
  // minDoorRating found a row for this wall, so there is at least one.
  if (Math.max(...limits) - Math.min(...limits) > 1e-9) return { s: "bad", name, recordId, problem: `rows for a ${wallHours} h wall disagree on ${RATING_TABLE_LITE_COLUMN}` };
  return { s: "ok", name, maxM2: limits[0]!, recordId };
}
