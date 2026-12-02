import { measure, unitCandidates, type Measure, type UnitCode } from "@permitzip/bim-units";

/** Local evidence, not a model quantity or a verified markup shape. */
export interface SuppliedQuantityCsv {
  readonly source: { readonly name: string; readonly digest: string };
  readonly status: "evidence_only";
  readonly rows: readonly { readonly line: number; readonly label: string; readonly quantity: Measure; readonly sourceUnit: UnitCode; readonly markupNote?: string }[];
  readonly excluded: readonly { readonly line: number; readonly reason: string }[];
}

export const MAX_QUANTITY_CSV_BYTES = 256 * 1024;
const MAX_ROWS = 200;
interface RecordLine { readonly line: number; readonly cells: readonly string[] }

function records(raw: string): RecordLine[] {
  const rows: RecordLine[] = [];
  let state: "start" | "plain" | "quoted" | "after" = "start";
  let cells: string[] = [], cell = "", line = 1, start = 1;
  const field = () => { cells.push(cell); cell = ""; state = "start"; };
  const row = () => {
    field();
    if (cells.length !== 1 || cells[0]?.trim()) rows.push({ line: start, cells });
    if (rows.length > MAX_ROWS + 1) throw new Error(`Use at most ${MAX_ROWS} data rows per CSV.`);
    cells = [];
  };
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    const newline = ch === "\n" || ch === "\r";
    if (state === "quoted") {
      if (ch === '"' && raw[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') state = "after";
      else if (newline) { cell += "\n"; line++; if (ch === "\r" && raw[i + 1] === "\n") i++; }
      else cell += ch;
    } else if (ch === ",") field();
    else if (newline) {
      row();
      line++; start = line;
      if (ch === "\r" && raw[i + 1] === "\n") i++;
    } else if (state === "start" && ch === '"') state = "quoted";
    else {
      if (state === "after" || ch === '"') throw new Error(`CSV line ${line} has an unexpected quote or text after a closing quote.`);
      cell += ch; state = "plain";
    }
  }
  if (state === "quoted") throw new Error(`CSV field starting on line ${start} has no closing quote.`);
  if (state !== "start" || cells.length) row();
  return rows;
}

export function stageQuantityCsv(raw: string, source: SuppliedQuantityCsv["source"]): SuppliedQuantityCsv {
  if (!source.name.trim() || source.name.length > 200 || !/^sha256:[a-f0-9]{64}$/.test(source.digest)) {
    throw new Error("This local CSV needs a readable filename and SHA-256 snapshot hash.");
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_QUANTITY_CSV_BYTES) throw new Error("Choose a UTF-8 CSV no larger than 256 KiB.");
  const [header, ...data] = records(raw.replace(/^\ufeff/, ""));
  const heading = header?.cells.map((c) => c.trim()).join(",");
  if (heading !== "label,kind,quantity,unit" && heading !== "label,kind,quantity,unit,markup_note") {
    throw new Error("Use the header label,kind,quantity,unit with optional markup_note as the last column.");
  }
  const rows: SuppliedQuantityCsv["rows"][number][] = [], excluded: SuppliedQuantityCsv["excluded"][number][] = [];
  for (const { line, cells } of data) {
    const [label, kind, value, unit, markupNote] = cells.map((c) => c.trim());
    const exclude = (reason: string) => excluded.push({ line, reason });
    if (cells.length !== header!.cells.length) { exclude("The row has the wrong number of columns."); continue; }
    if (!label || label.length > 120 || (markupNote?.length ?? 0) > 250) { exclude("Give each row a label of up to 120 characters and a markup note of up to 250."); continue; }
    if (kind !== "count" && kind !== "length" && kind !== "area" && kind !== "volume" && kind !== "mass") {
      exclude("Use count, length, area, volume, or mass for kind."); continue;
    }
    const n = value && /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) ? Number(value) : NaN;
    const code = unit && unitCandidates(unit).find((candidate) => candidate === unit);
    if (!code || !Number.isFinite(n)) { exclude("Use a nonnegative decimal number and a unit code such as ea, m, or m2."); continue; }
    try {
      const quantity = measure(kind, n, code);
      if (!Number.isFinite(quantity.value) || (kind === "count" && !Number.isSafeInteger(quantity.value))) throw new Error("Invalid quantity");
      rows.push({ line, label, quantity, sourceUnit: code, ...(markupNote ? { markupNote } : {}) });
    } catch { exclude("The unit does not match the kind, or the quantity is out of range."); }
  }
  return { source, status: "evidence_only", rows, excluded };
}
