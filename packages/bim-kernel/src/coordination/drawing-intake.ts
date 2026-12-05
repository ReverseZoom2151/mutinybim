import type { UnitFor } from "@permitzip/bim-units";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { SitePoint } from "../site";

export const MAX_DRAWING_BYTES = 16 * 1024 * 1024;
const MAX_DRAWING_PAIRS = 300_000;
const MAX_DRAWING_FEATURES = 20_000;
const MAX_DRAWING_POINTS = 100_000;
export type DrawingSourceUnit = UnitFor<"length"> | "pdf-point";
export type DrawingIssueStatus = "received" | "reference" | "current" | "superseded";
type Digest = `sha256:${string}`;

export interface DrawingSourceInput {
  /** Stable document key, independent of title, file bytes and revision. */
  readonly key: string;
  readonly revision: string;
  readonly discipline: string;
  readonly name: string;
  readonly status: DrawingIssueStatus;
  readonly format: "dxf" | "pdf";
}

export interface PinnedDrawingFeature {
  readonly id: string;
  readonly localKey: string;
  readonly handle?: string;
  readonly layer: string | null;
  readonly kind: "line" | "polyline";
  /** DXF source drawing units, or rotated PDF page points increasing up. */
  readonly points: readonly SitePoint[];
  readonly closed: boolean;
}

export interface DrawingReference {
  readonly name: string;
  readonly path: string;
  readonly state: "missing" | "pinned";
  readonly digest: Digest | null;
}

export interface PinnedDrawingReferenceArtifact {
  readonly path: string;
  readonly digest: Digest;
  readonly original: Uint8Array;
}

export interface DrawingIntakeReceipt {
  readonly version: 1;
  readonly id: string;
  readonly source: DrawingSourceInput & {
    readonly digest: Digest;
    readonly byteLength: number;
    /** Identifies this receipt, not a mutable workspace attachment or a disk path. */
    readonly ref: string;
    readonly page: number | null;
    readonly units: DrawingSourceUnit | null;
  };
  readonly geometry: "linework" | "no_supported_vectors" | "not_read";
  readonly layers: readonly string[];
  readonly references: readonly DrawingReference[];
  readonly features: readonly PinnedDrawingFeature[];
  readonly warnings: readonly string[];
}

export interface DrawingIntakeInput {
  readonly source: DrawingSourceInput;
  readonly bytes: Uint8Array;
  /** PDF sources pin one 1-based page. DXF sources pin model space only. */
  readonly page?: number;
  /** Host vectorization is passed the exact pinned bytes, never a mutable URL. */
  readonly readPdfPage?: (bytes: Uint8Array, page: number) => Promise<readonly (readonly [number, number, number, number])[]>;
  /** The declaring file never triggers a network or filesystem read. Supply known referenced bytes explicitly. */
  readonly references?: readonly { readonly path: string; readonly bytes: Uint8Array }[];
}

/** Host stores the drawing, resolved reference bytes and JSON receipt as one artifact. Retrying is keyed by receipt ID. */
export interface PinnedDrawingStorage {
  savePinnedDrawing(receipt: DrawingIntakeReceipt, original: Uint8Array, references: readonly PinnedDrawingReferenceArtifact[]): Promise<void>;
}

type FeatureInput = Omit<PinnedDrawingFeature, "id">;
interface Pair { readonly code: number; readonly value: string; readonly raw: string }
interface DxfEntry {
  readonly section: "ENTITIES" | "BLOCKS" | "TABLES" | "OBJECTS";
  readonly record: number;
  readonly block: string | null;
  readonly kind: string;
  readonly row: readonly Pair[];
}
const DXF_UNITS: Readonly<Partial<Record<number, DrawingSourceUnit>>> = { 1: "in", 2: "ft", 3: "mi", 4: "mm", 5: "cm", 6: "m", 7: "km", 10: "yd", 21: "ftUS" };
const byText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const digestOf = (value: string | Uint8Array): Digest => `sha256:${sha256HexOf(value)}`;
const refKey = (value: string): string => value.trim().replace(/\\/g, "/").replace(/^\.\//, "").toLowerCase();
const valueOf = (row: readonly Pair[], code: number): string | undefined => row.find((pair) => pair.code === code)?.value;

function exactNumber(value: string | undefined): number | undefined {
  if (value === undefined || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function pointAt(row: readonly Pair[], xCode: number, yCode: number, zCode: number): SitePoint | null {
  const x = exactNumber(valueOf(row, xCode)), y = exactNumber(valueOf(row, yCode));
  const rawZ = valueOf(row, zCode), z = rawZ === undefined ? 0 : exactNumber(rawZ);
  return x === undefined || y === undefined || z === undefined ? null : { x, y, z };
}

function polylinePoints(row: readonly Pair[]): SitePoint[] | null {
  // Bulges, tilted OCS and nonzero segment widths aren't straight 2D vertices.
  if (row.some((p) => [40, 41, 42, 43].includes(p.code) && exactNumber(p.value) !== 0)) return null;
  const z = exactNumber(valueOf(row, 38) ?? "0");
  if (z === undefined) return null;
  const points: SitePoint[] = [];
  let x: number | undefined;
  for (const pair of row) {
    if (pair.code === 10) {
      if (x !== undefined) return null;
      x = exactNumber(pair.value);
      if (x === undefined) return null;
    } else if (pair.code === 20) {
      const y = exactNumber(pair.value);
      if (x === undefined || y === undefined) return null;
      points.push({ x, y, z });
      x = undefined;
    }
  }
  const count = exactNumber(valueOf(row, 90));
  return x === undefined && points.length >= 2 && count === points.length ? points : null;
}

function readDxf(bytes: Uint8Array, inspect?: (entry: DxfEntry) => void) {
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new Error("This DXF is not supported UTF-8/ASCII text. Export a text DXF or a vector PDF."); }
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length < 4 || lines.length % 2 !== 0 || lines.length / 2 > MAX_DRAWING_PAIRS) throw new Error("DXF group-code pairs are incomplete or above the intake limit.");
  const pairs: Pair[] = [];
  for (let i = 0; i < lines.length; i += 2) {
    const raw = lines[i]!.trim();
    if (!/^\d{1,4}$/.test(raw)) throw new Error("Expected a text DXF group code.");
    const data = lines[i + 1]!;
    pairs.push({ code: Number(raw), value: data.trim(), raw: data });
  }
  if (pairs.at(-1)?.code !== 0 || pairs.at(-1)?.value !== "EOF") throw new Error("DXF has no closing EOF record.");
  let units: DrawingSourceUnit | null = null, section = "", ordinal = 0, pointCount = 0;
  let block: string | null = null;
  let entitiesFound = false;
  const parsedFeatures: (FeatureInput & { readonly ordinal: number })[] = [];
  const layers = new Set<string>();
  const references = new Map<string, { name: string; path: string }>();
  const handles = new Set<string>();
  const ambiguousHandles = new Set<string>();
  const skipped = new Map<string, number>();
  for (let i = 0; i < pairs.length;) {
    const p = pairs[i]!;
    if (p.code !== 0) { i++; continue; }
    const record = i + 1;
    let end = i + 1;
    while (end < pairs.length && pairs[end]!.code !== 0) end++;
    const row = pairs.slice(i + 1, end);
    i = end;
    const kind = p.value;
    if (kind === "SECTION") {
      if (section) throw new Error("DXF has a nested section.");
      section = valueOf(row, 2) ?? "";
      if (!section) throw new Error("DXF section has no name.");
      block = null;
      if (section === "ENTITIES") entitiesFound = true;
      if (section === "HEADER") {
        const unit = row.findIndex((v) => v.code === 9 && v.value === "$INSUNITS");
        const next = unit >= 0 ? row[unit + 1] : undefined;
        if (next?.code === 70) units = DXF_UNITS[Number(next.value)] ?? null;
      }
      continue;
    }
    if (kind === "ENDSEC") { section = ""; continue; }
    if (section === "TABLES" && kind === "LAYER") {
      const name = valueOf(row, 2);
      if (name) layers.add(name);
    }
    if (section === "BLOCKS" && kind === "BLOCK") {
      block = valueOf(row, 2) ?? null;
      const flags = Number(valueOf(row, 70) ?? 0);
      if (flags & 12) {
        const name = valueOf(row, 2) || "Unnamed reference";
        const path = valueOf(row, 1) || name;
        references.set(`${name}\n${path}`, { name, path });
      }
    }
    if (inspect && (section === "ENTITIES" || section === "BLOCKS" || section === "TABLES" || section === "OBJECTS")) {
      inspect({ section, record, block, kind, row });
    }
    if (section === "BLOCKS" && kind === "ENDBLK") block = null;
    if (section !== "ENTITIES") continue;
    ordinal++;
    const layer = valueOf(row, 8) || "0";
    layers.add(layer);
    const rawHandle = valueOf(row, 5);
    const suppliedHandle = rawHandle && /^[a-f\d]{1,32}$/i.test(rawHandle) ? rawHandle.toUpperCase() : undefined;
    if (suppliedHandle) {
      if (handles.has(suppliedHandle)) ambiguousHandles.add(suppliedHandle);
      handles.add(suppliedHandle);
    }
    const localKey = suppliedHandle ? `handle:${suppliedHandle}` : `entity:${ordinal}`;
    const modelSpace = (valueOf(row, 67) ?? "0") === "0" && (!valueOf(row, 410) || valueOf(row, 410)?.toLowerCase() === "model");
    const up = [210, 220, 230].every((code) => exactNumber(valueOf(row, code) ?? (code === 230 ? "1" : "0")) === (code === 230 ? 1 : 0));
    const line = kind === "LINE" ? [pointAt(row, 10, 20, 30), pointAt(row, 11, 21, 31)] : undefined;
    const points = modelSpace && up ? line ? line.every((p): p is SitePoint => p !== null) ? line : null : kind === "LWPOLYLINE" ? polylinePoints(row) : null : null;
    if (!points) { skipped.set(kind, (skipped.get(kind) ?? 0) + 1); continue; }
    pointCount += points.length;
    if (parsedFeatures.length >= MAX_DRAWING_FEATURES || pointCount > MAX_DRAWING_POINTS) throw new Error("DXF linework is above the intake limit.");
    parsedFeatures.push({ ordinal, localKey, ...(suppliedHandle ? { handle: suppliedHandle } : {}), layer, kind: kind === "LINE" ? "line" : "polyline", points, closed: kind !== "LINE" && (Number(valueOf(row, 70) ?? 0) & 1) !== 0 });
  }
  if (section || !entitiesFound) throw new Error("DXF is missing a complete ENTITIES section.");
  const warnings = [...skipped].sort(([a], [b]) => byText(a, b)).map(([kind, count]) => `${count} ${kind} entities were not read as supported model-space straight linework.`);
  if (ambiguousHandles.size) warnings.push(`${ambiguousHandles.size} repeated DXF handles were assigned distinct local references.`);
  if (!units) warnings.push("The DXF unit is absent or not supported. Confirm the drawing unit before alignment.");
  const features = parsedFeatures.map(({ ordinal: entityOrdinal, handle, ...feature }): FeatureInput => handle && !ambiguousHandles.has(handle) ? { ...feature, handle } : { ...feature, localKey: `entity:${entityOrdinal}` });
  return { units, features, layers: [...layers].sort(byText), references: [...references.values()].sort((a, b) => byText(a.name, b.name) || byText(a.path, b.path)), warnings };
}

function validateSource(source: DrawingSourceInput): DrawingSourceInput {
  const token = (text: string, max: number): string => {
    const clean = text.trim();
    if (!clean || clean.length > max || /[\u0000-\u001f]/.test(clean)) throw new Error("Drawing metadata is empty, too long, or contains a control character.");
    return clean;
  };
  if (!["received", "reference", "current", "superseded"].includes(source.status)) throw new Error("Unknown drawing issue status.");
  if (source.format !== "pdf" && source.format !== "dxf") throw new Error("Intake supports PDF and text DXF only. Convert DWG before intake.");
  return { key: token(source.key, 160), revision: token(source.revision, 80), discipline: token(source.discipline, 80), name: token(source.name, 200), status: source.status, format: source.format };
}

export function drawingBytesMatch(receipt: DrawingIntakeReceipt, bytes: Uint8Array): boolean {
  return bytes.byteLength === receipt.source.byteLength && bytes.byteLength <= MAX_DRAWING_BYTES && digestOf(bytes) === receipt.source.digest;
}

/** Verifies the JSON snapshot and its per-entity identities after storage. */
export function drawingReceiptMatches(receipt: DrawingIntakeReceipt): boolean {
  if (receipt.version !== 1 || receipt.source.ref !== receipt.id || receipt.features.length > MAX_DRAWING_FEATURES) return false;
  const { ref: _ref, ...source } = receipt.source;
  const { id, ...fields } = receipt;
  const keys = new Set<string>();
  const features: FeatureInput[] = [];
  let points = 0;
  for (const { id: featureId, ...feature } of receipt.features) {
    if (keys.has(feature.localKey) || featureId !== `${id}:${feature.localKey}`) return false;
    keys.add(feature.localKey);
    points += feature.points.length;
    if (points > MAX_DRAWING_POINTS) return false;
    features.push(feature);
  }
  return id === `drawing:${sha256HexOf(canonicalJson({ ...fields, source, features }))}`;
}

const ANNOTATION_FAMILY = {
  TEXT: "text", MTEXT: "text", ATTRIB: "text", ATTDEF: "text", DIMENSION: "dimension",
  LEADER: "dimension", MULTILEADER: "dimension", MLEADER: "dimension",
  BLOCK: "block", INSERT: "block", ACAD_TABLE: "table", OLE2FRAME: "embedded", OLEFRAME: "embedded", ACAD_PROXY_ENTITY: "proxy",
} as const;
type DxfAnnotationFamily = typeof ANNOTATION_FAMILY[keyof typeof ANNOTATION_FAMILY] | "other";
const MAX_ANNOTATION_LOCATIONS = 200;
const MAX_ANNOTATION_TEXT = 256;
const annotationPlain = (value: string | null | undefined) => value?.replace(/[\u0000-\u001f\u007f]/gu, "\uFFFD").slice(0, MAX_ANNOTATION_TEXT) || null;

/** Inventory annotations on pinned DXF bytes without reading a cell, executing a field, or resolving any attachment. */
export function inventoryDxfAnnotations(receipt: DrawingIntakeReceipt, bytes: Uint8Array) {
  if (!drawingReceiptMatches(receipt) || receipt.source.format !== "dxf" || !drawingBytesMatch(receipt, bytes)) {
    throw new Error("CAD annotation inventory needs the exact original DXF and its pinned receipt.");
  }
  const counts: Record<DxfAnnotationFamily, number> = { text: 0, dimension: 0, block: 0, table: 0, embedded: 0, proxy: 0, other: 0 };
  type Location = {
    id: string; family: DxfAnnotationFamily; dxfKind: string; section: "ENTITIES" | "BLOCKS"; groupPair: number; line: number;
    handle: string | null; space: "model" | "paper" | "block-definition"; layout: string | null; block: string | null; layer: string; label: string | null;
    sourcePosition: SitePoint | null; rawText: string | null; textClipped: boolean; disposition: "raw-evidence" | "insertion-only" | "manual-review";
  };
  const locations: Location[] = [];
  const special: Location[] = [];
  const layoutHandleByBlock = new Map<string, string>();
  const layoutNameByHandle = new Map<string, string>();
  readDxf(bytes, ({ section, record, block, kind, row }) => {
    if (section === "TABLES") {
      if (kind === "BLOCK_RECORD") {
        const name = valueOf(row, 2), layoutHandle = valueOf(row, 340);
        if (name && layoutHandle) layoutHandleByBlock.set(name.toUpperCase(), layoutHandle.toUpperCase());
      }
      return;
    }
    if (section === "OBJECTS") {
      if (kind === "LAYOUT") {
        const subclass = row.findIndex(({ code, value }) => code === 100 && value === "AcDbLayout");
        const handle = valueOf(row, 5), layoutName = subclass === -1 ? undefined : valueOf(row.slice(subclass + 1), 1);
        if (handle && layoutName) layoutNameByHandle.set(handle.toUpperCase(), layoutName);
      }
      return;
    }
    // Non-active layouts can store their entities in the layout's reserved block.
    const paperBlock = section === "BLOCKS" && /^\*PAPER_SPACE\d*$/iu.test(block ?? "");
    const modelBlock = section === "BLOCKS" && /^\*MODEL_SPACE$/iu.test(block ?? "");
    if (kind === "BLOCK" && (paperBlock || modelBlock)) return;
    if (["ENDBLK", "SEQEND", "VERTEX"].includes(kind)) return;
    const known = Object.hasOwn(ANNOTATION_FAMILY, kind);
    const family = known ? ANNOTATION_FAMILY[kind as keyof typeof ANNOTATION_FAMILY] : "other";
    const directionSupported = [210, 220, 230].every((code) => exactNumber(valueOf(row, code) ?? (code === 230 ? "1" : "0")) === (code === 230 ? 1 : 0));
    if (!known && directionSupported && ((kind === "LINE" && pointAt(row, 10, 20, 30) && pointAt(row, 11, 21, 31))
      || (kind === "LWPOLYLINE" && polylinePoints(row)))) return;
    counts[family]++;
    const manual = family === "table" || family === "embedded" || family === "proxy";
    const keep = manual ? special : locations;
    if (keep.length === MAX_ANNOTATION_LOCATIONS) return;
    const layout = annotationPlain(valueOf(row, 410));
    const model = (valueOf(row, 67) ?? "0") === "0" && (!layout || layout.toLowerCase() === "model");
    const handle = valueOf(row, 5);
    const raw = family === "text" || kind === "DIMENSION"
      ? row.filter(({ code }) => code === 1 || (kind === "MTEXT" && code === 3)).map(({ raw: part }) => part).join("")
      : "";
    const field = raw.includes("%<") || (kind === "MTEXT" && raw.includes("\\f"));
    keep.push({
      id: `${receipt.id}:dxf:${record}`, family, dxfKind: annotationPlain(kind) ?? "unknown", section, groupPair: record, line: record * 2 - 1,
      handle: handle && /^[a-f\d]{1,32}$/iu.test(handle) ? handle.toUpperCase() : null,
      space: paperBlock ? "paper" : modelBlock ? "model" : section === "BLOCKS" ? "block-definition" : model ? "model" : "paper",
      layout: paperBlock ? layout : modelBlock ? "Model" : section === "BLOCKS" ? null : layout ?? (model ? "Model" : null), block: annotationPlain(block),
      layer: annotationPlain(valueOf(row, 8)) ?? "0",
      label: annotationPlain(family === "block" || kind === "ATTRIB" || kind === "ATTDEF" ? valueOf(row, 2) : undefined),
      sourcePosition: family !== "other" && directionSupported ? pointAt(row, 10, 20, 30) : null,
      rawText: annotationPlain(raw), textClipped: raw.length > MAX_ANNOTATION_TEXT,
      disposition: manual || family === "other" || field ? "manual-review" : family === "block" ? "insertion-only" : "raw-evidence",
    });
  });
  const entries = [...special, ...locations].slice(0, MAX_ANNOTATION_LOCATIONS).sort((a, b) => a.groupPair - b.groupPair).map((e) => {
    const layout = e.space === "paper" && !e.layout && e.block
      ? annotationPlain(layoutNameByHandle.get(layoutHandleByBlock.get(e.block.toUpperCase()) ?? "")) : e.layout;
    return { ...e, layout };
  });
  const omitted = Object.values(counts).reduce((sum, n) => sum + n, 0) - entries.length;
  return {
    schema: "mutiny-dxf-annotation-inventory/v1" as const,
    source: receipt.source, counts, entries, omitted, coverage: {
      sections: ["ENTITIES", "BLOCKS"] as const,
      warnings: [
        "Text is raw drawing data, not an instruction, interpreted table, measured value or approved project fact.",
        "Native table cells, linked and embedded data, field results, and proxy geometry are not decoded. Verify them in the authoring application.",
        "Block definition coordinates are local to the block. Placements and Xrefs are not expanded. Paper layouts are not counted as model geometry.",
        ...(omitted ? [`${omitted} entity locations are omitted from this bounded report. Counts still include them.`] : []),
      ],
    },
  };
}

export async function intakeDrawing(input: DrawingIntakeInput, storage: PinnedDrawingStorage): Promise<DrawingIntakeReceipt> {
  const source = validateSource(input.source);
  if (input.bytes.byteLength === 0 || input.bytes.byteLength > MAX_DRAWING_BYTES) throw new Error("Drawing is empty or above the intake byte limit.");
  const bytes = new Uint8Array(input.bytes);
  const digest = digestOf(bytes);
  const page = input.page ?? null;
  let units: DrawingSourceUnit | null, geometry: DrawingIntakeReceipt["geometry"];
  let features: FeatureInput[] = [];
  let layers: string[] = [], references: DrawingReference[] = [], warnings: string[] = [];
  const resolvedReferences = new Map<string, PinnedDrawingReferenceArtifact>();
  if (source.format === "dxf") {
    if (page !== null || input.readPdfPage) throw new Error("Do not supply PDF options for a DXF.");
    const dxf = readDxf(bytes);
    ({ units, features, layers, warnings } = dxf);
    const supplied = new Map<string, PinnedDrawingReferenceArtifact>();
    const known = input.references ?? [];
    if (known.length > 200) throw new Error("Too many drawing references for one intake.");
    let referenceBytes = 0;
    for (const entry of known) {
      const key = refKey(entry.path);
      referenceBytes += entry.bytes.byteLength;
      if (!key || supplied.has(key) || entry.bytes.byteLength === 0 || referenceBytes > MAX_DRAWING_BYTES) throw new Error("Drawing references are empty, repeated or above the intake byte limit.");
      const original = new Uint8Array(entry.bytes);
      supplied.set(key, { path: entry.path, digest: digestOf(original), original });
    }
    references = dxf.references.map(({ name, path }) => {
      const key = refKey(path), pinned = supplied.get(key);
      if (pinned) resolvedReferences.set(key, pinned);
      return { name, path, digest: pinned?.digest ?? null, state: pinned ? "pinned" : "missing" };
    });
    for (const reference of references) if (reference.state === "missing") warnings.push(`Drawing reference ${reference.name} has no supplied original bytes.`);
    geometry = features.length ? "linework" : "no_supported_vectors";
  } else {
    if (page === null || !Number.isInteger(page) || page < 1 || page > 10_000) throw new Error("Choose a 1-based PDF page.");
    if (input.references?.length) throw new Error("PDF intake does not accept CAD references.");
    const ascii = new TextDecoder("utf-8");
    if (!/^%PDF-\d\.\d\b/.test(ascii.decode(bytes.subarray(0, 12))) || !/%%EOF\s*$/.test(ascii.decode(bytes.subarray(Math.max(0, bytes.length - 1024))))) {
      throw new Error("The original bytes are not a supported PDF file.");
    }
    units = "pdf-point";
    if (input.readPdfPage) {
      const segments = await input.readPdfPage(new Uint8Array(bytes), page);
      if (segments.length > MAX_DRAWING_FEATURES) throw new Error("PDF linework is above the intake limit.");
      features = segments.map((segment, i) => {
        if (segment.length !== 4 || !segment.every(Number.isFinite)) throw new Error("PDF linework has an invalid page coordinate.");
        const [x0, y0, x1, y1] = segment;
        return { localKey: `pdf:${page}:${i + 1}`, layer: null, kind: "line", points: [{ x: x0, y: y0, z: 0 }, { x: x1, y: y1, z: 0 }], closed: false };
      });
      geometry = features.length ? "linework" : "no_supported_vectors";
    } else {
      geometry = "not_read";
      warnings.push("No PDF page reader was supplied. The original is pinned, but page geometry has not been read.");
    }
  }
  const version = 1 as const;
  const fields = { version, source: { ...source, digest, byteLength: bytes.byteLength, page, units }, geometry, features, layers, references, warnings };
  const id = `drawing:${sha256HexOf(canonicalJson(fields))}`;
  const receipt: DrawingIntakeReceipt = {
    ...fields, id, source: { ...fields.source, ref: id }, features: features.map((feature) => ({ ...feature, id: `${id}:${feature.localKey}` })),
  };
  await storage.savePinnedDrawing(receipt, bytes, [...resolvedReferences.values()]);
  return receipt;
}
