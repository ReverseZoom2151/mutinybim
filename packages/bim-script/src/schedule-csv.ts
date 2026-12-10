import { sha256HexOf } from "@permitzip/bim-kernel";
import { parseMeasure, UnitError, type Kind } from "@permitzip/bim-units";

/**
 * O08: supplied CSV values staged against a schedule's own editable columns.
 * The CSV is evidence someone supplied: values are read as given (with
 * the unit the mapping or the row names), never measured or inferred. Each
 * line gets a status. Only lines the script chose, whose key matches exactly
 * one schedule row, apply; a blank cell is left alone (never zero), and a
 * key that appears twice in the file applies on neither line.
 */

export const MAX_CSV_CHARS = 256 * 1024;
export const MAX_CSV_LINES = 2000;

export interface ScheduleCsvColumnMap {
  /** The CSV heading the values are under. */
  readonly csv: string;
  /** The schedule column (id or heading) they go to. */
  readonly column: string;
  /** For a quantity column: the unit every value in this CSV column is in ("m2", "ft", "kW"), unless a value names its own. */
  readonly unit?: string;
  /** For a quantity column: the CSV heading that names each line's unit instead (mixed units). */
  readonly unitFrom?: string;
}

export interface ScheduleCsvCellsSpec {
  /** The CSV text: the first line is headings. */
  readonly csv: string;
  /** Optional hash from the reviewed copy. A different CSV is refused before any edit. */
  readonly expectedCsvHash?: string;
  /** Which CSV heading holds each line's key, and the schedule column it must equal (exact text). */
  readonly match: { readonly csv: string; readonly column: string };
  /** CSV heading → schedule column, explicitly; headings not named here are ignored. */
  readonly columns: readonly ScheduleCsvColumnMap[];
  /** The CSV lines chosen to apply, by line number in the file (the heading line is 1). Nothing else applies. */
  readonly apply: readonly number[];
}

export type ScheduleCsvLineStatus = "applied" | "not_selected" | "blank_key" | "duplicate_key" | "no_row" | "several_rows" | "invalid" | "nothing_to_apply";

export interface ScheduleCsvCell {
  readonly column: string;
  /** The text exactly as the CSV had it. */
  readonly supplied: string;
  readonly unit: string | null;
  /** Saved target value for a readable cell, in the schedule's own value representation. */
  readonly priorValue?: number | string | boolean | null;
  readonly status: "applies" | "blank" | "invalid";
  readonly reason?: string;
}

export interface ScheduleCsvLine {
  /** Line number in the file (the heading line is 1). */
  readonly line: number;
  readonly key: string;
  readonly status: ScheduleCsvLineStatus;
  /** The schedule row it matched, when exactly one did. */
  readonly row?: string;
  readonly cells: readonly ScheduleCsvCell[];
  readonly reason?: string;
}

export interface ScheduleCsvReceipt {
  /** sha256 of the CSV text as given. */
  readonly csvHash: string;
  readonly basis: "supplied";
  readonly mapping: {
    readonly match: ScheduleCsvCellsSpec["match"];
    readonly columns: readonly ScheduleCsvColumnMap[];
    readonly selectedLines: readonly number[];
  };
  readonly counts: Readonly<Record<ScheduleCsvLineStatus, number>>;
  /** Every data line, in file order (at most 2000). */
  readonly lines: readonly ScheduleCsvLine[];
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. Returns rows with their starting line numbers, or why not. */
export function parseCsv(text: string): { readonly rows: readonly { readonly line: number; readonly fields: readonly string[] }[] } | string {
  const rows: { line: number; fields: string[] }[] = [];
  let fields: string[] = [];
  let field = "";
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  let i = 0;
  const endRow = (): void => {
    fields.push(field);
    if (!(fields.length === 1 && fields[0] === "")) rows.push({ line: rowLine, fields });
    fields = [];
    field = "";
  };
  while (i < text.length) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false;
        i++;
        continue;
      }
      if (ch === "\n") line++;
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && field === "") { quoted = true; i++; continue; }
    if (ch === ",") { fields.push(field); field = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      endRow();
      if (ch === "\r" && text[i + 1] === "\n") i++;
      i++;
      line++;
      rowLine = line;
      continue;
    }
    field += ch;
    i++;
  }
  if (quoted) return `A quoted value that starts on line ${rowLine} never closes.`;
  if (field !== "" || fields.length > 0) endRow();
  return { rows };
}

export interface CsvTarget {
  readonly columns: readonly { readonly id: string; readonly heading: string; readonly valueType: string; readonly quantityKind?: string }[];
  readonly rows: readonly { readonly key: string; readonly cells: Readonly<Record<string, number | string | boolean | null>> }[];
}

export interface CsvCellEdit { readonly row: string; readonly column: string; readonly value: number | string | boolean }

/** How the schedule writes one cell: the edit's commands, or why it can't (a computed column, a type-wide change). */
export type CsvCellPlan<C> = { readonly ok: true; readonly commands: readonly C[]; readonly affectedElementIds: readonly string[] } | { readonly ok: false; readonly reason: string };

/** Stages the CSV against the schedule's rows and columns: every line's status, and the cell edits of the chosen lines that apply. Throws (in words) only for a CSV or mapping it cannot read at all. */
export function stageScheduleCsv<C>(spec: ScheduleCsvCellsSpec, target: CsvTarget, plan: (edit: CsvCellEdit) => CsvCellPlan<C>, fail: (message: string) => never): { readonly receipt: ScheduleCsvReceipt; readonly commands: readonly C[]; readonly affectedElementIds: readonly string[] } {
  if (typeof spec.csv !== "string" || spec.csv.length > MAX_CSV_CHARS) fail(`Give the CSV as text, at most ${MAX_CSV_CHARS} characters.`);
  const csvHash = `sha256:${sha256HexOf(spec.csv)}`;
  if (spec.expectedCsvHash !== undefined && spec.expectedCsvHash !== csvHash) fail("The supplied CSV does not match the reviewed SHA-256. Review the current CSV again before applying lines.");
  const parsed = parseCsv(spec.csv);
  if (typeof parsed === "string") fail(parsed);
  const [head, ...data] = parsed.rows;
  if (!head) fail("The CSV is empty: the first line should be its headings.");
  if (data.length > MAX_CSV_LINES) fail(`The CSV has ${data.length} lines; stage at most ${MAX_CSV_LINES} at a time.`);
  const headings = head.fields.map((h) => h.trim());
  const at = (heading: string): number => {
    const n = headings.indexOf(heading.trim());
    if (n < 0) fail(`The CSV has no heading "${heading}". Its headings are: ${headings.join(", ")}.`);
    if (headings.indexOf(heading.trim(), n + 1) !== -1) fail(`More than one CSV column has heading "${heading}". Give the columns distinct headings before applying.`);
    return n;
  };
  const columnOf = (ref: string) => {
    const id = target.columns.find((x) => x.id === ref);
    if (id) return id;
    const matches = target.columns.filter((x) => x.heading.toLowerCase() === ref.trim().toLowerCase());
    if (matches.length > 1) fail(`Several schedule columns are headed "${ref}". Use the exact column id.`);
    const match = matches[0];
    if (!match) fail(`The schedule has no column "${ref}".`);
    return match;
  };
  const keyAt = at(spec.match.csv);
  const keyColumn = columnOf(spec.match.column);
  const mappedColumns = new Set<string>();
  const maps = spec.columns.map((m) => {
    const column = columnOf(m.column);
    if (column.id === keyColumn.id) fail(`"${m.column}" is the column lines are matched by; it is not written.`);
    if (mappedColumns.has(column.id)) fail(`"${m.column}" maps to a schedule column that is already mapped. Choose one CSV source for it.`);
    mappedColumns.add(column.id);
    if (m.unit !== undefined && m.unitFrom !== undefined) fail(`Give "${m.column}" a fixed unit or a CSV unit heading, not both.`);
    if (!column.quantityKind && (m.unit || m.unitFrom)) fail(`"${m.column}" is not a quantity column; it takes no unit.`);
    return { map: m, column, valueAt: at(m.csv), unitAt: m.unitFrom ? at(m.unitFrom) : null };
  });
  if (maps.length === 0) fail("Map at least one CSV heading to a schedule column (columns).");
  const chosen = new Set(spec.apply);

  const keyCount = new Map<string, number>();
  for (const r of data) {
    const key = (r.fields[keyAt] ?? "").trim();
    if (key) keyCount.set(key, (keyCount.get(key) ?? 0) + 1);
  }
  const rowsByKey = new Map<string, string[]>();
  const cellsByRow = new Map(target.rows.map((row) => [row.key, row.cells] as const));
  for (const row of target.rows) {
    const v = row.cells[keyColumn.id];
    if (v === null || v === undefined) continue;
    const text = String(v).trim();
    rowsByKey.set(text, [...(rowsByKey.get(text) ?? []), row.key]);
  }

  const lines: ScheduleCsvLine[] = [];
  const commands: C[] = [];
  const affected = new Set<string>();
  for (const r of data) {
    const key = (r.fields[keyAt] ?? "").trim();
    const cells: ScheduleCsvCell[] = maps.map(({ map, column, valueAt, unitAt }) => {
      const supplied = r.fields[valueAt] ?? "";
      const unitText = unitAt === null ? (map.unit ?? null) : ((r.fields[unitAt] ?? "").trim() || null);
      const base = { column: column.heading, supplied, unit: unitText };
      if (supplied.trim() === "") return { ...base, status: "blank" as const };
      return { ...base, status: "applies" as const };
    });
    const status = ((): { status: ScheduleCsvLineStatus; row?: string; reason?: string } => {
      if (!key) return { status: "blank_key", reason: `No ${spec.match.csv} on this line.` };
      if ((keyCount.get(key) ?? 0) > 1) return { status: "duplicate_key", reason: `${key} is on more than one line of the CSV; neither applies.` };
      const rows = rowsByKey.get(key) ?? [];
      if (rows.length === 0) return { status: "no_row", reason: `No schedule row has ${keyColumn.heading} ${key}.` };
      if (rows.length > 1) return { status: "several_rows", reason: `${rows.length} schedule rows have ${keyColumn.heading} ${key}; a CSV line goes to exactly one.` };
      return { status: chosen.has(r.line) ? "applied" : "not_selected", row: rows[0]! };
    })();
    // Read the values (for every matched line, so a person sees bad values before choosing).
    const lineCommands: C[] = [];
    const lineAffected: string[] = [];
    const read = cells.map((cell, n): ScheduleCsvCell => {
      if (cell.status !== "applies" || !status.row) return cell;
      const { column } = maps[n]!;
      const reviewed = { ...cell, priorValue: cellsByRow.get(status.row)?.[column.id] ?? null };
      const value = readValue(cell.supplied.trim(), cell.unit, column);
      if (typeof value === "object") return { ...reviewed, status: "invalid", reason: value.reason };
      const planned = plan({ row: status.row, column: column.id, value });
      if (!planned.ok) return { ...reviewed, status: "invalid", reason: planned.reason };
      lineCommands.push(...planned.commands);
      lineAffected.push(...planned.affectedElementIds);
      return reviewed;
    });
    let final: ScheduleCsvLine = { line: r.line, key, ...status, cells: read };
    if (status.status === "applied") {
      if (read.some((c) => c.status === "invalid")) final = { ...final, status: "invalid", reason: "A value on this line can't be read; nothing on it applies." };
      else if (lineCommands.length === 0) final = { ...final, status: "nothing_to_apply", reason: "Every mapped value on this line is blank." };
      else {
        commands.push(...lineCommands);
        for (const id of lineAffected) affected.add(id);
      }
    }
    lines.push(final);
  }
  for (const n of chosen) if (!data.some((r) => r.line === n)) fail(`Line ${n} is not a data line of the CSV (the heading is line 1).`);
  const counts = Object.fromEntries((["applied", "not_selected", "blank_key", "duplicate_key", "no_row", "several_rows", "invalid", "nothing_to_apply"] as const).map((s) => [s, lines.filter((l) => l.status === s).length])) as Record<ScheduleCsvLineStatus, number>;
  return { receipt: { csvHash, basis: "supplied", mapping: {
    match: { csv: spec.match.csv, column: keyColumn.id },
    columns: maps.map(({ map, column }) => ({ ...map, column: column.id })),
    selectedLines: [...chosen].sort((a, b) => a - b),
  }, counts, lines }, commands, affectedElementIds: [...affected] };
}

/** One supplied value for one column: a number in SI for a quantity column (unit required), a number, yes/no, or text. */
function readValue(text: string, unit: string | null, column: CsvTarget["columns"][number]): number | string | boolean | { readonly reason: string } {
  if (column.quantityKind) {
    const hasOwnUnit = /[a-zA-Z°'"]/.test(text);
    if (!hasOwnUnit && !unit) return { reason: `Say which unit ${column.heading} is in (unit or unitFrom); a bare number is not assumed.` };
    try {
      return parseMeasure(hasOwnUnit ? text : `${text} ${unit}`, column.quantityKind as Kind).value;
    } catch (error) {
      if (error instanceof UnitError) return { reason: error.message };
      throw error;
    }
  }
  if (column.valueType === "number" || column.valueType === "integer") {
    const n = Number(text.replace(/,/g, ""));
    return Number.isFinite(n) ? n : { reason: `${text} is not a number.` };
  }
  if (column.valueType === "boolean") {
    const t = text.toLowerCase();
    if (["yes", "true", "y", "1"].includes(t)) return true;
    if (["no", "false", "n", "0"].includes(t)) return false;
    return { reason: `${text} is not yes or no.` };
  }
  return text;
}
