// SPDX-License-Identifier: Apache-2.0
import { displayUnit, findUnit, fromSI, UNITS, type Kind, type UnitCode } from "@permitzip/bim-units";
import type { ModelState, ViewElement } from "../../types";
import type { ScheduleDefinitionV2 } from "../definition";
import type { SchedulePhase } from "../phase";
import { columnDisplayOverride } from "./cell-text";
import { cellAt } from "./column-values";
import type { ScheduleCsvColumnMap } from "./csv-fill";
import { openScheduleWithFallback, scheduleProfile } from "./session";
import { SCHEDULE_VARIES_TEXT, type RowSetColumn } from "./types";
import { scheduleV1ToV2 } from "./v1";

/**
 * A schedule's rows as CSV text (#2307, #2320): the file a dealer prices from,
 * or the one a person edits and pastes back into `editScheduleCells`.
 *
 * - One heading line from the schedule's columns, then one line per schedule
 *   row in the order the schedule shows them. Totals and group headings are
 *   not data rows, so they are left out.
 * - RFC 4180: comma separated, CRLF line ends, a value with a comma, quote,
 *   CR or LF quoted, a quote inside doubled.
 * - UTF-8 with no byte-order mark. Units in headings are ASCII unit codes
 *   ("m2", not "m²") whenever the unit reads back from its code.
 * - A quantity is a plain number in the unit its heading names, to 12
 *   significant figures: the number the schedule holds, not the rounded text
 *   the sheet prints, so the file reads back to the same value.
 * - A text value a spreadsheet would run as a formula (one starting with
 *   `=`, `+`, `-`, `@`, a tab or a CR, other than a plain negative number)
 *   gets a leading apostrophe, and is counted. Read back, such a cell keeps
 *   the apostrophe, so it is the one kind of cell that doesn't round trip.
 */

/** Data lines (schedule rows) one file holds, at most. */
export const SCHEDULE_CSV_EXPORT_MAX_ROWS = 20_000;

/** Thrown when a view can't be written as CSV. The message says why. */
export class ScheduleCsvExportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleCsvExportError";
  }
}

export interface ScheduleCsvExportColumn {
  /** Schedule column id. */
  readonly id: string;
  /** The schedule's own heading. */
  readonly heading: string;
  /** The heading as the CSV has it: the schedule's, with the unit in brackets for a quantity. */
  readonly csv: string;
  readonly valueType: RowSetColumn["valueType"];
  readonly quantityKind?: Kind;
  /** For a quantity: the unit every value in this column is written in, as the heading names it. */
  readonly unit?: string;
  /** True when a typed value can go back into this column one row at a time (what a CSV fill can write). */
  readonly fillable: boolean;
}

export interface ScheduleCsvSkippedColumn {
  readonly id: string;
  readonly heading: string;
  readonly reason: string;
}

export interface ScheduleCsvProtectedCell {
  /** Line in the file where the row starts, as the CSV fill numbers lines (the heading is line 1). */
  readonly line: number;
  readonly column: string;
}

export interface ScheduleCsvExport {
  readonly name: string;
  /** The whole file. */
  readonly text: string;
  readonly encoding: "utf-8";
  readonly byteOrderMark: false;
  readonly columns: readonly ScheduleCsvExportColumn[];
  /** Schedule rows written, one data line each. */
  readonly rows: number;
  /** Columns the schedule has and the file doesn't, with why. */
  readonly skippedColumns: readonly ScheduleCsvSkippedColumn[];
  /** Text cells written with a leading apostrophe so a spreadsheet shows them and runs nothing. */
  readonly protectedCells: readonly ScheduleCsvProtectedCell[];
}

const FORMULA_START = /^[=+@\t\r]/;
const PLAIN_NUMBER = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?$|^[+-]?\.\d+$/;
const NEEDS_QUOTES = /[",\r\n]/;
const ASCII = /^[\x21-\x7e]+$/;

/** True when a spreadsheet would run this text as a formula (the same rule the CSV fill refuses by). */
export function csvRunsAsFormula(text: string): boolean {
  return FORMULA_START.test(text) || (text.startsWith("-") && !PLAIN_NUMBER.test(text));
}

/** One CSV value: an apostrophe first when it would run as a formula, quoted when RFC 4180 asks. */
export function csvField(text: string, protect = true): string {
  const safe = protect && csvRunsAsFormula(text) ? `'${text}` : text;
  return NEEDS_QUOTES.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** A finite number as plain decimal text, to 12 significant figures, never in exponent form. */
export function csvNumber(value: number): string {
  if (!Number.isFinite(value)) return "";
  const rounded = Number(value.toPrecision(12));
  const plain = String(rounded === 0 ? 0 : rounded);
  if (!/e/i.test(plain)) return plain;
  return rounded.toFixed(20).replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
}

/** The unit text a heading names, chosen so `findUnit` reads it back as the same unit for this kind. */
function headingUnit(unit: UnitCode, kind: Kind): string {
  if (ASCII.test(unit) && findUnit(unit, kind) === unit) return unit;
  const symbol = UNITS[unit]?.symbol ?? unit;
  return findUnit(symbol, kind) === unit ? symbol : unit;
}

/** The v2 definition a schedule view keeps, or why it has none a CSV can be written from. */
export function scheduleCsvDefinitionOf(view: ViewElement): ScheduleDefinitionV2 {
  if (view.viewType !== "schedule") throw new ScheduleCsvExportError(`${view.name} is a ${view.viewType.replace("_", " ")}, not a schedule. A CSV is written from a schedule view.`);
  const props = view.props;
  if (props?.scheduleV2) {
    if (props.scheduleV2.presentation.kind === "form") throw new ScheduleCsvExportError(`${view.name} is a form schedule (a panel or feeder form), not a list. A CSV is written from a list schedule.`);
    return props.scheduleV2;
  }
  if (props?.formSchedule) throw new ScheduleCsvExportError(`${view.name} is a form schedule (a panel or feeder form), not a list. A CSV is written from a list schedule.`);
  if (props?.schedule) return scheduleV1ToV2(props.schedule);
  throw new ScheduleCsvExportError(`Schedule view "${view.name}" has no definition yet, so there is nothing to write.`);
}

/** The schedule view `id` names on this model, or why not. */
export function scheduleCsvViewOf(model: Pick<ModelState, "elements">, id: string): ViewElement {
  const el = model.elements[id];
  if (!el || el.kind !== "view" || el.deleted) throw new ScheduleCsvExportError(`There is no view "${id}" on this model.`);
  return el;
}

/**
 * Writes `def`'s rows on `model` as CSV text. `phase` is the view's phase setting,
 * as the sheet prints it. Throws `ScheduleCsvExportError` when the schedule has no
 * column a CSV can hold, or more rows than one file takes.
 */
export function writeScheduleCsv(model: ModelState, def: ScheduleDefinitionV2, opts: { readonly viewId: string; readonly phase?: SchedulePhase }): ScheduleCsvExport {
  const session = openScheduleWithFallback(model, def, { viewId: opts.viewId, revision: model.revision, ...(opts.phase ? { phase: opts.phase } : {}) });
  const set = session.rows();
  if (set.rowCount > SCHEDULE_CSV_EXPORT_MAX_ROWS) throw new ScheduleCsvExportError(`${def.name} has ${set.rowCount} rows; one CSV holds at most ${SCHEDULE_CSV_EXPORT_MAX_ROWS}. Filter the schedule (by level, say) and write it in parts.`);
  const profile = scheduleProfile(def, model.settings?.unitSystem);
  const defById = new Map(def.columns.map((c) => [c.id, c]));
  const skippedColumns: ScheduleCsvSkippedColumn[] = [];
  const written: { readonly column: RowSetColumn; readonly unit?: UnitCode; readonly out: ScheduleCsvExportColumn }[] = [];
  const used = new Map<string, number>();
  for (const column of set.columns) {
    if (column.kind === "expand") {
      skippedColumns.push({ id: column.id, heading: column.heading, reason: "It lists nested rows under each row, which one CSV line can't hold." });
      continue;
    }
    const kind = column.quantityKind;
    const unit = column.valueType === "quantity" && kind ? displayUnit(kind, profile, columnDisplayOverride(column, defById.get(column.id), profile)) : undefined;
    const unitText = unit && kind ? headingUnit(unit, kind) : undefined;
    const base = unitText ? `${column.heading} (${unitText})` : column.heading;
    const seen = used.get(base) ?? 0;
    used.set(base, seen + 1);
    const csv = seen === 0 ? base : `${base} [${column.id}]`;
    written.push({
      column,
      ...(unit ? { unit } : {}),
      out: {
        id: column.id,
        heading: column.heading,
        csv,
        valueType: column.valueType,
        ...(kind ? { quantityKind: kind } : {}),
        ...(unitText ? { unit: unitText } : {}),
        fillable: column.writer?.scope === "instance",
      },
    });
  }
  if (written.length === 0) throw new ScheduleCsvExportError(`${def.name} has no column a CSV line can hold. Nothing was written.`);
  const protectedCells: ScheduleCsvProtectedCell[] = [];
  // Lines as the CSV fill numbers them: where each row starts, counting line breaks inside quoted values.
  const breaks = (text: string) => text.match(/\r\n|\r|\n/g)?.length ?? 0;
  const head = written.map(({ out }) => csvField(out.csv)).join(",");
  const lines: string[] = [head];
  let line = 2 + breaks(head);
  for (let i = 0; i < set.rowCount; i++) {
    const key = set.rowKeys[i];
    const varies = key !== undefined && set.rowElementIds?.[i] ? session.rawDifferences?.(key) : undefined;
    const at = line;
    const text = written
      .map(({ column, unit, out }) => {
        if (key !== undefined && (set.varying?.get(column.id)?.has(key) || varies?.has(column.id))) return csvField(SCHEDULE_VARIES_TEXT);
        const value = cellAt(set.values.get(column.id), i);
        if (value === null) return "";
        if (typeof value === "number") return csvNumber(unit ? fromSI(value, unit) : value);
        if (typeof value === "boolean") return value ? "Yes" : "No";
        if (csvRunsAsFormula(value)) protectedCells.push({ line: at, column: out.id });
        return csvField(value);
      })
      .join(",");
    lines.push(text);
    line += 1 + breaks(text);
  }
  return {
    name: def.name,
    text: lines.join("\r\n") + "\r\n",
    encoding: "utf-8",
    byteOrderMark: false,
    columns: written.map(({ out }) => out),
    rows: set.rowCount,
    skippedColumns,
    protectedCells,
  };
}

/**
 * The map that reads a file `writeScheduleCsv` wrote back through the CSV fill
 * (`checkScheduleCsv`, `stageScheduleCsvFill`): lines matched on `key` (a text
 * or choice column, by id or heading), and every other column a row can be
 * typed into, with its unit. Columns it can't fill are left out.
 */
export function scheduleCsvFillMap(file: Pick<ScheduleCsvExport, "columns">, key: string): { readonly match: { readonly csv: string; readonly column: string }; readonly columns: readonly ScheduleCsvColumnMap[] } {
  const found = file.columns.find((c) => c.id === key) ?? file.columns.filter((c) => c.heading.toLowerCase() === key.trim().toLowerCase())[0];
  if (!found) throw new ScheduleCsvExportError(`The file has no column "${key}" to match lines on. Its columns are: ${file.columns.map((c) => c.id).join(", ")}.`);
  if (found.valueType !== "text" && found.valueType !== "choice") throw new ScheduleCsvExportError(`Match lines on a text column such as a mark; "${found.heading}" holds ${found.valueType} values.`);
  const columns = file.columns
    .filter((c) => c.id !== found.id && c.fillable)
    .map((c): ScheduleCsvColumnMap => ({ csv: c.csv, column: c.id, ...(c.unit ? { unit: c.unit } : {}) }));
  return { match: { csv: found.csv, column: found.id }, columns };
}
