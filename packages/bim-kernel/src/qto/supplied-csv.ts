import { measure, unitCandidates, type Measure, type UnitCode } from "@permitzip/bim-units";
import { measureReferencePoints } from "../spaces/reference-measurement";
import type { DrawingUnderlay } from "../spaces/types";
import type { Vec2 } from "../types";

export type SuppliedQuantityMark = {
  readonly kind: "point" | "polyline" | "polygon";
  readonly drawingId: string;
  readonly page: number;
  readonly digest: string;
  /** PDF page points from the lower-left, not calibrated model coordinates. */
  readonly points: readonly Vec2[];
};

export type SuppliedQuantityMarkReview =
  | { readonly line: number; readonly state: "on_page"; readonly mark: SuppliedQuantityMark; readonly pageSize: Vec2 }
  | { readonly line: number; readonly state: "missing" | "stale" | "unread" | "invalid"; readonly reason: string };

export interface SuppliedDrawingPageObservation {
  readonly digest: string;
  readonly size: Vec2;
}

/** Local evidence, not a model quantity or a verified markup shape. */
export interface SuppliedQuantityCsv {
  readonly source: { readonly name: string; readonly digest: string };
  readonly status: "evidence_only";
  readonly rows: readonly {
    readonly line: number;
    readonly label: string;
    readonly itemId?: string;
    readonly quantity: Measure;
    readonly sourceUnit: UnitCode;
    readonly markupNote?: string;
    readonly markup?: SuppliedQuantityMark | { readonly invalid: string };
  }[];
  readonly excluded: readonly { readonly line: number; readonly reason: string }[];
  readonly selection?: { readonly notSelectedLines: readonly number[] };
}

export const MAX_QUANTITY_CSV_BYTES = 256 * 1024;
const MAX_ROWS = 200;
const MAX_MARK_POINTS = 64;
const MAX_MARK_PAGES = 20;
const PDF_DIGEST = /^sha256:[a-f0-9]{64}$/;
const NONNEGATIVE = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const TEXT_HEADER = "label,kind,quantity,unit,markup_note";
export const QUANTITY_CSV_MARK_HEADER = TEXT_HEADER + ",drawing_id,page,drawing_sha256,markup_shape,markup_points";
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

function parseMark(fields: readonly string[]): SuppliedQuantityCsv["rows"][number]["markup"] {
  if (!fields.some(Boolean)) return undefined;
  const [drawingId, pageText, digest, kind, pointText] = fields;
  const page = Number(pageText);
  if (!drawingId || drawingId.length > 150 || /[\u0000-\u001f]/u.test(drawingId) || !pageText || !/^[1-9]\d*$/.test(pageText) ||
      !Number.isSafeInteger(page) || !digest || !PDF_DIGEST.test(digest)) {
    return { invalid: "Give the mark an exact drawing ID, page number and PDF SHA-256 digest." };
  }
  if (kind !== "point" && kind !== "polyline" && kind !== "polygon") return { invalid: "Use point, polyline or polygon for the mark shape." };
  const pairs = pointText?.split("|") ?? [];
  if (pairs.length > MAX_MARK_POINTS) return { invalid: "Use at most 64 points for a supplied mark." };
  const points: Vec2[] = [];
  for (const pair of pairs) {
    const values = pair.trim().split(/\s+/);
    const [x, y] = values.map(Number);
    if (values.length !== 2 || !values.every((v) => NONNEGATIVE.test(v)) || !Number.isFinite(x) || !Number.isFinite(y)) {
      return { invalid: "Write each supplied point as two nonnegative PDF coordinates separated by a space." };
    }
    points.push({ x: x!, y: y! });
  }
  if ((kind === "point" && points.length !== 1) || (kind === "polyline" && points.length < 2) ||
      (kind === "polygon" && points.length < 3)) {
    return { invalid: "Use one point for a point, at least two for a line, or at least three for a polygon." };
  }
  return { kind, drawingId, page, digest, points };
}

/** Check location only. The supplied quantity is never measured or accepted by this check. */
export function reviewSuppliedQuantityMarks(csv: SuppliedQuantityCsv, underlays: readonly DrawingUnderlay[],
  observations?: ReadonlyMap<string, SuppliedDrawingPageObservation>): readonly SuppliedQuantityMarkReview[] {
  const sources = new Map(underlays.map((u) => [u.id as string, u.source]));
  return csv.rows.flatMap((row): SuppliedQuantityMarkReview[] => {
    const mark = row.markup;
    if (!mark) return [];
    const line = row.line;
    if ("invalid" in mark) return [{ line, state: "invalid", reason: mark.invalid }];
    const source = sources.get(mark.drawingId);
    if (!source || source.format !== "pdf") return [{ line, state: "missing", reason: "The named PDF underlay is not in this model." }];
    if (source.page !== mark.page || (source.sourceDigest !== undefined && PDF_DIGEST.test(source.sourceDigest) && source.sourceDigest !== mark.digest)) {
      return [{ line, state: "stale", reason: "The saved drawing page or revision does not match the CSV." }];
    }
    if (source.sourceDigest !== mark.digest) return [{ line, state: "unread", reason: "The saved underlay has no pinned PDF bytes for this mark." }];
    const observed = observations?.get(mark.drawingId);
    if (!observed || !PDF_DIGEST.test(observed.digest)) return [{ line, state: "unread", reason: "The original PDF bytes could not be checked." }];
    if (observed.digest !== mark.digest) return [{ line, state: "stale", reason: "The current PDF bytes do not match the CSV and the saved revision." }];
    const kind = mark.kind === "point" ? "count" : mark.kind === "polyline" ? "length" : "area";
    // Use the existing page geometry validator. The page-unit result is discarded, never used as a quantity.
    const geometry = measureReferencePoints(kind, mark.points, observed.size, 1);
    if (typeof geometry === "string") return [{ line, state: "invalid", reason: geometry }];
    return [{ line, state: "on_page", mark, pageSize: observed.size }];
  });
}

export function suppliedQuantityMarkPageIds(csv: SuppliedQuantityCsv | undefined): readonly string[] {
  return [...new Set(csv?.rows.flatMap(({ markup }) => markup && !("invalid" in markup) ? [markup.drawingId] : []))];
}

/** A snapshot selection keeps file and line provenance without importing the withheld values. */
export function selectSuppliedQuantityCsv(csv: SuppliedQuantityCsv, lines: ReadonlySet<number>): SuppliedQuantityCsv {
  const rows = csv.rows.filter((row) => lines.has(row.line));
  if (!rows.length || rows.length !== lines.size) throw new Error("Select at least one valid CSV data line from this file.");
  return { ...csv, rows, selection: { notSelectedLines: csv.rows.filter((row) => !lines.has(row.line)).map((row) => row.line) } };
}

export function stageQuantityCsv(raw: string, source: SuppliedQuantityCsv["source"]): SuppliedQuantityCsv {
  if (!source.name.trim() || source.name.length > 200 || !/^sha256:[a-f0-9]{64}$/.test(source.digest)) {
    throw new Error("This local CSV needs a readable filename and SHA-256 snapshot hash.");
  }
  if (new TextEncoder().encode(raw).byteLength > MAX_QUANTITY_CSV_BYTES) throw new Error("Choose a UTF-8 CSV no larger than 256 KiB.");
  const [header, ...data] = records(raw.replace(/^\ufeff/, ""));
  const heading = header?.cells.map((c) => c.trim()).join(",");
  const hasIds = heading?.endsWith(",item_id") === true;
  const profile = hasIds ? heading!.slice(0, -",item_id".length) : heading;
  const hasMarks = profile === QUANTITY_CSV_MARK_HEADER;
  if (!heading || header?.cells.length !== heading.split(",").length ||
      (profile !== "label,kind,quantity,unit" && profile !== TEXT_HEADER && !hasMarks)) {
    throw new Error("Use the header label,kind,quantity,unit with optional markup_note, or the complete drawing-mark header. Append item_id to use item IDs.");
  }
  const rows: SuppliedQuantityCsv["rows"][number][] = [], excluded: SuppliedQuantityCsv["excluded"][number][] = [];
  const markPages = new Set<string>();
  const ids = new Map<string, number>();
  if (hasIds) for (const { cells } of data) {
    if (cells.length !== header!.cells.length) continue;
    const itemId = cells.at(-1)!.trim();
    if (itemId) ids.set(itemId, (ids.get(itemId) ?? 0) + 1);
  }
  for (const { line, cells } of data) {
    const fields = cells.map((c) => c.trim());
    const itemId = hasIds ? fields.pop() : undefined;
    const [label, kind, value, unit, markupNote, ...markFields] = fields;
    const exclude = (reason: string) => excluded.push({ line, reason });
    if (cells.length !== header!.cells.length) { exclude("The row has the wrong number of columns."); continue; }
    if (hasIds && (!itemId || itemId.length > 120 || /[\u0000-\u001f]/u.test(itemId))) { exclude("Give the row a readable item ID of up to 120 characters."); continue; }
    if (itemId && (ids.get(itemId) ?? 0) > 1) { exclude(`Duplicate item ID "${itemId}". Every occurrence was withheld.`); continue; }
    if (!label || label.length > 120 || (markupNote?.length ?? 0) > 250) { exclude("Give each row a label of up to 120 characters and a markup note of up to 250."); continue; }
    if (kind !== "count" && kind !== "length" && kind !== "area" && kind !== "volume" && kind !== "mass") {
      exclude("Use count, length, area, volume, or mass for kind."); continue;
    }
    const n = value && NONNEGATIVE.test(value) ? Number(value) : NaN;
    const code = unit && unitCandidates(unit).find((candidate) => candidate === unit);
    if (!code || !Number.isFinite(n)) { exclude("Use a nonnegative decimal number and a unit code such as ea, m, or m2."); continue; }
    try {
      const quantity = measure(kind, n, code);
      if (!Number.isFinite(quantity.value) || (kind === "count" && !Number.isSafeInteger(quantity.value))) throw new Error("Invalid quantity");
      let markup = hasMarks ? parseMark(markFields) : undefined;
      if (markup && !("invalid" in markup) && !markPages.has(markup.drawingId)) {
        if (markPages.size === MAX_MARK_PAGES) markup = { invalid: "Use at most 20 named PDF underlays per CSV." };
        else markPages.add(markup.drawingId);
      }
      rows.push({ line, label, quantity, sourceUnit: code, ...(itemId ? { itemId } : {}), ...(markupNote ? { markupNote } : {}), ...(markup ? { markup } : {}) });
    } catch { exclude("The unit does not match the kind, or the quantity is out of range."); }
  }
  return { source, status: "evidence_only", rows, excluded };
}
