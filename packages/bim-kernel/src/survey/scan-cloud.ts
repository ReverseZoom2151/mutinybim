/**
 * A linked point cloud (issue #2272, first slice): a survey scan a host links as a reference, read on the host into a
 * bounded, decimated sample in model millimetres. The points never enter the model: a host keeps the file (named by
 * its content digest) and hands a script's run the sample, the way it hands a linked IFC model's index.
 *
 * What it trusts: nothing it would have to guess. A LAS file's coordinates are numbers in whatever unit its coordinate
 * system uses, and a file need not say which, so the person linking it states the unit and how the file sits in the
 * model (`ScanBasis`). Any coordinate system the file carries is cited (which records, and the WKT text if there is
 * one), never read for a unit, datum or transformation. A link without a stated unit is refused.
 *
 * Read here: uncompressed LAS 1.2–1.4, point formats 0–10, and PLY 1.0 point clouds (ASCII or binary little-endian,
 * vertex x, y, z and optional red, green, blue; #5279), at most 10 million points and 250 MB. LAZ and E57 are not
 * read; a host converts them outside and links the uncompressed copy. A PLY mesh (one that lists faces) is refused.
 */

export const SCAN_LIMITS = {
  /** The most bytes a linked file may have. */
  bytes: 250_000_000,
  /** The most points a linked file may hold. */
  points: 10_000_000,
  /** The most points a run's sample holds: the voxel grows until the sample fits. */
  samplePoints: 60_000,
  /** The finest sample spacing, mm. */
  minVoxelMm: 5,
  /** Model coordinates further than this from the origin (100 km) are refused: state a translation that brings the scan near the model. */
  extentMm: 100_000_000,
} as const;

/** The linear unit a scan's coordinates are in, as the person linking it states it. */
export type ScanUnit = "m" | "mm" | "ft" | "us_ft";
export const SCAN_UNITS: readonly ScanUnit[] = ["m", "mm", "ft", "us_ft"];
const MM_PER_UNIT: Readonly<Record<ScanUnit, number>> = { m: 1000, mm: 1, ft: 304.8, us_ft: 1_200_000 / 3937 };

/**
 * How the file sits in the model, as the person linking it states it: model = turn(file × unit, rotationDeg about the
 * origin) + translation. `file_origin` is no turn and no translation (the file's origin is the model's).
 */
export type ScanBasis =
  | { readonly kind: "file_origin" }
  | { readonly kind: "stated"; readonly translationMm: { readonly x: number; readonly y: number; readonly z: number }; readonly rotationDeg: number };

/** The point cloud file formats read here. */
export type ScanFormat = "las" | "ply";
export const SCAN_FORMATS: readonly ScanFormat[] = ["las", "ply"];

/** A point cloud a host links to a model: the file by digest, and what the person stated about it. */
export interface ScanLink {
  /** The link's id, as a script names it (`reads.pointClouds`). */
  readonly id: string;
  readonly label: string;
  /** The file's content digest (`sha384:<hex>`). A host checks the bytes against it before reading. */
  readonly digest: string;
  /** The file's format, as the person linking it states it: `las` (uncompressed) or `ply` (a point cloud, not a mesh). */
  readonly format: ScanFormat;
  readonly units: ScanUnit;
  readonly basis: ScanBasis;
  /** Says the cloud is made up (a demo), so nothing reads it as a survey of a real building. */
  readonly synthetic?: boolean;
}

/** Coordinate system records the file carries: cited, never interpreted. */
export interface ScanCrsCitation {
  /** LASF_Projection records found: 2112 is WKT, 34735 GeoKeys, 34736 and 34737 their values, 2111 WKT math. */
  readonly records: readonly { readonly where: "vlr" | "evlr"; readonly recordId: number; readonly bytes: number }[];
  /** The WKT text as written (first 400 characters), or null. Shown to the person; nothing reads a unit or datum from it. */
  readonly wkt: string | null;
  readonly interpreted: false;
}

/** A linked cloud as a run reads it: what the file says, what the person stated, and a bounded sample in model mm. */
export interface ScanCloud {
  readonly linkId: string;
  readonly label: string;
  readonly digest: string;
  readonly format: ScanFormat;
  /** The file's format version: `1.2` to `1.4` for LAS, `1.0` for PLY. */
  readonly version: string;
  /** The LAS point format (0 to 10); null for a PLY file. */
  readonly pointFormat: number | null;
  /** How a PLY file's body is written; absent for LAS. */
  readonly encoding?: PlyEncoding;
  readonly units: ScanUnit;
  readonly basis: ScanBasis;
  readonly synthetic: boolean;
  readonly crs: ScanCrsCitation;
  /** Points in the file. */
  readonly pointCount: number;
  /** The file header's box, in the file's own unit and frame. A PLY header has none: this is the box of its points. */
  readonly headerBounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  /** Sample spacing: one point kept per cube of this size, mm. */
  readonly voxelMm: number;
  /** The sample's box in model mm. */
  readonly boundsMm: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  /** The sample, x y z in model mm, three numbers a point. */
  readonly points: readonly number[];
  /** Optional sRGB bytes, one red, green, blue triple per point in sample order. */
  readonly colorsRgb?: readonly number[];
}

// Byte offset of the first little-endian RGB channel within each LAS point format.
const RGB_OFFSET: Partial<Record<number, number>> = { 2: 20, 3: 28, 5: 28, 7: 30, 8: 30, 10: 30 };
const MIN_RECORD = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67];

/** Why a link can't be read, in words for the person. */
export class ScanReadError extends Error {
  override readonly name = "ScanReadError";
}

/** Checks a link's stated fields; returns the problem in words, or null. */
export function scanLinkProblem(link: ScanLink): string | null {
  if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(link.id)) return "A point cloud link id is 1 to 64 lowercase letters, digits, dots, dashes or underscores.";
  if (!/^sha384:[0-9a-f]{96}$/.test(link.digest)) return `Point cloud ${link.id}: give the file's digest as sha384:<96 hex digits>.`;
  if (!SCAN_FORMATS.includes(link.format)) return `Point cloud ${link.id}: only uncompressed LAS and PLY are read. Convert LAZ or E57 outside MutinyBIM and link the LAS copy.`;
  if (!SCAN_UNITS.includes(link.units)) return `Point cloud ${link.id}: state the unit its coordinates are in (m, mm, ft or us_ft). It is never guessed from the file.`;
  const b = link.basis;
  if (!b || (b.kind !== "file_origin" && b.kind !== "stated")) return `Point cloud ${link.id}: state how it sits in the model: file_origin, or a translation and rotation.`;
  if (b.kind === "stated") {
    const t = b.translationMm;
    if (!t || ![t.x, t.y, t.z, b.rotationDeg].every((n) => typeof n === "number" && Number.isFinite(n))) return `Point cloud ${link.id}: the stated translation and rotation must be finite numbers.`;
  }
  return null;
}

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/**
 * Reads a linked LAS file into a bounded sample in model mm. The caller checked the bytes against `link.digest`.
 * Throws `ScanReadError` with the reason in words.
 */
export function readScanCloud(bytes: Uint8Array, link: ScanLink, limits: { readonly samplePoints?: number; readonly voxelMm?: number } = {}): ScanCloud {
  const problem = scanLinkProblem(link);
  if (problem) throw new ScanReadError(problem);
  if (bytes.byteLength > SCAN_LIMITS.bytes) throw new ScanReadError(`Point cloud ${link.id} is over 250 MB. Thin it outside MutinyBIM and link the smaller copy.`);
  if (link.format === "ply") return readPlyCloud(bytes, link, limits);
  if (bytes.byteLength < 227 || String.fromCharCode((bytes[0] ?? 0), (bytes[1] ?? 0), (bytes[2] ?? 0), (bytes[3] ?? 0)) !== "LASF") throw new ScanReadError(`Point cloud ${link.id} is not a LAS file.`);
  const h = view(bytes);
  const minor = h.getUint8(25);
  const size = h.getUint16(94, true);
  const dataAt = h.getUint32(96, true);
  const vlrs = h.getUint32(100, true);
  const minHeader = minor === 2 ? 227 : minor === 3 ? 235 : minor === 4 ? 375 : 0;
  if (h.getUint8(24) !== 1 || !minHeader) throw new ScanReadError(`Point cloud ${link.id}: only uncompressed LAS 1.2 to 1.4 is read.`);
  if (size < minHeader || size > 4096 || dataAt < size || dataAt > bytes.byteLength || vlrs > 1024 || vlrs * 54 > dataAt - size) {
    throw new ScanReadError(`Point cloud ${link.id}: the LAS header, point offset or record count is out of bounds.`);
  }
  const rawFormat = h.getUint8(104);
  const wktFlag = (h.getUint16(6, true) & 16) !== 0;
  if (rawFormat & 0x80) throw new ScanReadError(`Point cloud ${link.id} is compressed (LAZ). Convert it to uncompressed LAS outside MutinyBIM and link that copy.`);
  const length = h.getUint16(105, true);
  const legacy = h.getUint32(107, true);
  const minimum = MIN_RECORD[rawFormat];
  if (!minimum || rawFormat > (minor === 2 ? 3 : minor === 3 ? 5 : 10) || length < minimum || length > 4096) {
    throw new ScanReadError(`Point cloud ${link.id}: LAS point format ${rawFormat} with ${length}-byte records is not read.`);
  }
  if (rawFormat >= 6 && !wktFlag) throw new ScanReadError(`Point cloud ${link.id}: LAS point formats 6 to 10 must set the WKT flag.`);
  const extCount = minor === 4 ? Number(h.getBigUint64(247, true)) : 0;
  if (minor === 4 && ((rawFormat >= 6 && legacy !== 0) || (extCount !== 0 && legacy !== 0 && extCount !== legacy))) {
    throw new ScanReadError(`Point cloud ${link.id}: the file's two point counts disagree.`);
  }
  const pointCount = extCount || legacy;
  if (pointCount < 1 || pointCount > SCAN_LIMITS.points) throw new ScanReadError(`Point cloud ${link.id}: link a file with 1 to 10,000,000 points.`);
  if (dataAt + pointCount * length > bytes.byteLength) throw new ScanReadError(`Point cloud ${link.id} ends before its last point.`);
  const scale = [131, 139, 147].map((at) => h.getFloat64(at, true));
  const offset = [155, 163, 171].map((at) => h.getFloat64(at, true));
  const headerMax = [179, 195, 211].map((at) => h.getFloat64(at, true)) as [number, number, number];
  const headerMin = [187, 203, 219].map((at) => h.getFloat64(at, true)) as [number, number, number];
  if (scale.some((s) => !Number.isFinite(s) || s <= 0) || [...offset, ...headerMin, ...headerMax].some((v) => !Number.isFinite(v)) || headerMin.some((min, axis) => min > (headerMax[axis] ?? 0))) {
    throw new ScanReadError(`Point cloud ${link.id}: the LAS scale, offset or header box is invalid.`);
  }

  // Coordinate system records: cited, never interpreted.
  const records: { where: "vlr" | "evlr"; recordId: number; bytes: number }[] = [];
  let wkt: string | null = null;
  const metadata = (count: number, where: "vlr" | "evlr", from: number, end: number) => {
    let at = from;
    const headerBytes = where === "vlr" ? 54 : 60;
    for (let i = 0; i < count; i++) {
      if (at + headerBytes > end) throw new ScanReadError(`Point cloud ${link.id}: a LAS metadata record runs past its bounds.`);
      const user = new TextDecoder().decode(bytes.subarray(at + 2, at + 18)).split("\0", 1)[0]?.trimEnd() ?? "";
      const recordId = h.getUint16(at + 18, true);
      const n = where === "vlr" ? h.getUint16(at + 20, true) : Number(h.getBigUint64(at + 20, true));
      const body = at + headerBytes;
      if (!Number.isSafeInteger(n) || body + n > end) throw new ScanReadError(`Point cloud ${link.id}: a LAS metadata record runs past its bounds.`);
      if (user === "laszip encoded") throw new ScanReadError(`Point cloud ${link.id} is compressed (LAZ). Convert it to uncompressed LAS outside MutinyBIM and link that copy.`);
      if (user === "LASF_Projection" && [2111, 2112, 34735, 34736, 34737].includes(recordId) && records.length < 32) {
        records.push({ where, recordId, bytes: n });
        if (recordId === 2112 && wkt === null) wkt = new TextDecoder().decode(bytes.subarray(body, body + Math.min(n, 400))).split("\0", 1)[0]?.trim() || null;
      }
      at = body + n;
    }
  };
  metadata(vlrs, "vlr", size, dataAt);
  if (minor === 4) {
    const evlrAt = Number(h.getBigUint64(235, true));
    const evlrs = h.getUint32(243, true);
    if (evlrs > 0) {
      if (evlrs > 1024 || evlrAt < dataAt + pointCount * length || evlrAt > bytes.byteLength) throw new ScanReadError(`Point cloud ${link.id}: the extended LAS metadata is out of bounds.`);
      metadata(evlrs, "evlr", evlrAt, bytes.byteLength);
    }
  }

  const sampler = new VoxelSampler(link, limits);
  for (let i = 0, at = dataAt; i < pointCount; i++, at += length) {
    sampler.add(
      h.getInt32(at, true) * (scale[0] ?? 0) + (offset[0] ?? 0),
      h.getInt32(at + 4, true) * (scale[1] ?? 0) + (offset[1] ?? 0),
      h.getInt32(at + 8, true) * (scale[2] ?? 0) + (offset[2] ?? 0),
      at,
    );
  }
  const rgbAt = RGB_OFFSET[rawFormat];
  // Use the high byte of each 16-bit channel. Leave near infrared and extra bytes alone.
  const sample = sampler.finish(rgbAt === undefined ? null : (record) => [h.getUint8(record + rgbAt + 1), h.getUint8(record + rgbAt + 3), h.getUint8(record + rgbAt + 5)]);
  return {
    linkId: link.id, label: link.label, digest: link.digest, format: "las", version: `1.${minor}`, pointFormat: rawFormat,
    units: link.units, basis: link.basis, synthetic: link.synthetic === true,
    crs: { records, wkt, interpreted: false },
    pointCount, headerBounds: { min: headerMin, max: headerMax }, ...sample,
  };
}

type Triple = [number, number, number];

/**
 * The sample every format shares: one point per voxel, the first the file lists; the voxel doubles until the sample
 * fits. Each point is taken from the file's unit and frame into the model by the stated unit and basis. A record
 * number (a byte offset) is kept with each point, so only the final representatives have their colour decoded.
 */
class VoxelSampler {
  private readonly unit: number;
  private readonly cos: number;
  private readonly sin: number;
  private readonly t: Triple;
  private readonly cap: number;
  private voxel: number;
  private kept = new Map<string, [x: number, y: number, z: number, record: number]>();

  constructor(private readonly link: ScanLink, limits: { readonly samplePoints?: number; readonly voxelMm?: number }) {
    this.unit = MM_PER_UNIT[link.units];
    const basis = link.basis;
    const turn = basis.kind === "stated" ? (basis.rotationDeg * Math.PI) / 180 : 0;
    this.cos = Math.cos(turn);
    this.sin = Math.sin(turn);
    this.t = basis.kind === "stated" ? [basis.translationMm.x, basis.translationMm.y, basis.translationMm.z] : [0, 0, 0];
    this.cap = Math.max(100, Math.min(SCAN_LIMITS.samplePoints, Math.floor(limits.samplePoints ?? SCAN_LIMITS.samplePoints)));
    this.voxel = Math.max(SCAN_LIMITS.minVoxelMm, limits.voxelMm ?? 20);
  }

  private keyOf(x: number, y: number, z: number): string {
    return `${Math.floor(x / this.voxel)},${Math.floor(y / this.voxel)},${Math.floor(z / this.voxel)}`;
  }

  /** Adds one point in the file's own unit and frame. */
  add(fileX: number, fileY: number, fileZ: number, record: number): void {
    const fx = fileX * this.unit;
    const fy = fileY * this.unit;
    const fz = fileZ * this.unit;
    const x = fx * this.cos - fy * this.sin + this.t[0];
    const y = fx * this.sin + fy * this.cos + this.t[1];
    const z = fz + this.t[2];
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || Math.abs(x) > SCAN_LIMITS.extentMm || Math.abs(y) > SCAN_LIMITS.extentMm || Math.abs(z) > SCAN_LIMITS.extentMm) {
      throw new ScanReadError(`Point cloud ${this.link.id} lands more than 100 km from the model origin under the stated unit and basis. State a translation that brings it to the model.`);
    }
    const k = this.keyOf(x, y, z);
    if (!this.kept.has(k)) {
      this.kept.set(k, [x, y, z, record]);
      while (this.kept.size > this.cap) this.rebucket();
    }
  }

  private rebucket(): void {
    this.voxel *= 2;
    const next = new Map<string, [number, number, number, number]>();
    for (const p of this.kept.values()) {
      const k = this.keyOf(p[0], p[1], p[2]);
      if (!next.has(k)) next.set(k, p);
    }
    this.kept = next;
  }

  /** The sample in model mm (to 0.1 mm), its box and spacing, and its colours when `colorOf` reads them. */
  finish(colorOf: ((record: number) => readonly [number, number, number]) | null): Pick<ScanCloud, "voxelMm" | "boundsMm" | "points" | "colorsRgb"> {
    const colorsRgb: number[] = [];
    const points: number[] = [];
    const min: Triple = [Infinity, Infinity, Infinity];
    const max: Triple = [-Infinity, -Infinity, -Infinity];
    for (const p of this.kept.values()) {
      if (colorOf) colorsRgb.push(...colorOf(p[3]));
      for (let axis = 0; axis < 3; axis++) {
        const v = Math.round((p[axis] ?? 0) * 10) / 10;
        points.push(v);
        if (v < (min[axis] ?? 0)) min[axis] = v;
        if (v > (max[axis] ?? 0)) max[axis] = v;
      }
    }
    return { voxelMm: this.voxel, boundsMm: { min, max }, points, ...(colorOf ? { colorsRgb } : {}) };
  }
}

/** How a PLY file's body is written. Big-endian binary is refused. */
export type PlyEncoding = "ascii" | "binary_little_endian";

interface PlyType {
  readonly size: number;
  readonly read: (v: DataView, at: number) => number;
  /** For colour: 8 or 16 for an unsigned byte or short, 0 for a float in 0 to 1, null when it can't be a colour. */
  readonly colorBits: 8 | 16 | 0 | null;
}
const PLY_TYPE_LIST: readonly (readonly [readonly string[], PlyType])[] = [
  [["char", "int8"], { size: 1, read: (v, at) => v.getInt8(at), colorBits: null }],
  [["uchar", "uint8"], { size: 1, read: (v, at) => v.getUint8(at), colorBits: 8 }],
  [["short", "int16"], { size: 2, read: (v, at) => v.getInt16(at, true), colorBits: null }],
  [["ushort", "uint16"], { size: 2, read: (v, at) => v.getUint16(at, true), colorBits: 16 }],
  [["int", "int32"], { size: 4, read: (v, at) => v.getInt32(at, true), colorBits: null }],
  [["uint", "uint32"], { size: 4, read: (v, at) => v.getUint32(at, true), colorBits: null }],
  [["float", "float32"], { size: 4, read: (v, at) => v.getFloat32(at, true), colorBits: 0 }],
  [["double", "float64"], { size: 8, read: (v, at) => v.getFloat64(at, true), colorBits: 0 }],
];
const PLY_TYPES: ReadonlyMap<string, PlyType> = new Map(PLY_TYPE_LIST.flatMap(([names, type]) => names.map((n) => [n, type] as const)));
/** The integer types a list property's count may have. */
const PLY_COUNT_TYPES: ReadonlySet<string> = new Set(["char", "int8", "uchar", "uint8", "short", "int16", "ushort", "uint16", "int", "int32", "uint", "uint32"]);
const PLY_HEADER_BYTES = 65_536;
const PLY_LINE_BYTES = 1024;
const PLY_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

interface PlyProperty { readonly name: string; readonly type: PlyType; readonly list: boolean }
interface PlyElement { readonly name: string; readonly count: number; readonly props: PlyProperty[] }

/**
 * Reads a PLY 1.0 point cloud (#5279, slice 2), written from the public PLY format: the `vertex` element's x, y and
 * z, and red, green and blue when all three are there (unsigned bytes as they are, unsigned shorts by their high
 * byte, floats from 0 to 1). ASCII and binary little-endian bodies are read. Refused, with the reason: big-endian
 * binary, a malformed or over-long header, a mesh (any faces listed, with or without vertices), a file with no
 * vertices, over the point limit, or one that ends early. The unit is never read from the file: a PLY file doesn't
 * say it, and its comments are not read. Elements after the vertices are skipped; elements before them must have a
 * fixed size.
 */
function readPlyCloud(bytes: Uint8Array, link: ScanLink, limits: { readonly samplePoints?: number; readonly voxelMm?: number }): ScanCloud {
  const bad = (why: string) => new ScanReadError(`Point cloud ${link.id}: ${why}`);
  const magic = String.fromCharCode(bytes[0] ?? 0, bytes[1] ?? 0, bytes[2] ?? 0, bytes[3] ?? 0);
  if (magic !== "ply\n" && (magic !== "ply\r" || bytes[4] !== 10)) throw new ScanReadError(`Point cloud ${link.id} is not a PLY file.`);

  // The header: plain text lines up to end_header, in its first 64 KiB.
  const lines: string[] = [];
  const limit = Math.min(bytes.byteLength, PLY_HEADER_BYTES);
  let dataAt = -1;
  for (let at = 0; at < limit;) {
    const nl = bytes.indexOf(10, at);
    if (nl < 0 || nl >= limit) break;
    let line = "";
    for (let i = at; i < nl; i++) {
      const c = bytes[i] ?? 0;
      if (c > 126 || (c < 32 && c !== 9 && c !== 13)) throw bad("the PLY header is not plain text.");
      line += String.fromCharCode(c);
    }
    at = nl + 1;
    line = line.trim();
    if (line === "end_header") { dataAt = at; break; }
    lines.push(line);
  }
  if (dataAt < 0) throw bad("the PLY header has no end_header line in its first 64 KiB.");
  let format: string | null = null;
  let version = "";
  const elements: PlyElement[] = [];
  for (const line of lines.slice(1)) {
    const w = line.split(/\s+/);
    const keyword = w[0] ?? "";
    if (keyword === "" || keyword === "comment" || keyword === "obj_info") continue;
    if (keyword === "format") {
      if (format !== null || elements.length || w.length !== 3) throw bad("the PLY header's format line is missing, repeated or malformed.");
      format = w[1] ?? "";
      version = w[2] ?? "";
    } else if (keyword === "element") {
      const count = Number(w[2]);
      if (format === null) throw bad("the PLY header's format line is missing or not first.");
      if (w.length !== 3 || !/^\d{1,15}$/.test(w[2] ?? "") || !Number.isSafeInteger(count)) throw bad("a PLY element line is malformed.");
      if (elements.some((e) => e.name === w[1])) throw bad(`the PLY header lists element ${(w[1] ?? "").slice(0, 40)} twice.`);
      elements.push({ name: w[1] ?? "", count, props: [] });
    } else if (keyword === "property") {
      const element = elements[elements.length - 1];
      const list = w[1] === "list";
      const typeName = list ? w[3] ?? "" : w[1] ?? "";
      const type = PLY_TYPES.get(typeName);
      const name = w[list ? 4 : 2] ?? "";
      if (!element || w.length !== (list ? 5 : 3) || !type || (list && !PLY_COUNT_TYPES.has(w[2] ?? ""))) {
        throw bad("a PLY property line is malformed.");
      }
      if (element.props.some((p) => p.name === name)) throw bad(`the PLY element ${element.name.slice(0, 40)} lists property ${name.slice(0, 40)} twice.`);
      element.props.push({ name, type, list });
    } else {
      throw bad(`the PLY header has a line it can't read: ${keyword.slice(0, 40)}.`);
    }
  }
  if (format === "binary_big_endian") throw new ScanReadError(`Point cloud ${link.id} is big-endian binary PLY. Only ASCII and binary little-endian PLY are read: convert it outside MutinyBIM and link that copy.`);
  if ((format !== "ascii" && format !== "binary_little_endian") || version !== "1.0") throw bad("only PLY 1.0, ASCII or binary little-endian, is read.");
  const encoding: PlyEncoding = format;
  const faces = elements.filter((e) => (e.name === "face" || e.name === "tristrips") && e.count > 0).reduce((n, e) => n + e.count, 0);
  if (faces > 0) throw new ScanReadError(`Point cloud ${link.id} is a PLY mesh: it lists ${faces} faces. A mesh is not read as a survey. Link the scan's points as a PLY or LAS point cloud.`);
  const vertexAt = elements.findIndex((e) => e.name === "vertex");
  const vertex = elements[vertexAt];
  if (!vertex || vertex.count === 0) throw bad("the PLY file holds no vertex points.");
  if (vertex.count > SCAN_LIMITS.points) throw bad("link a file with 1 to 10,000,000 points.");
  if (vertex.props.some((p) => p.list)) throw bad("the PLY vertex element has a list property. Only single values are read.");
  // Each vertex property, where it sits in a binary record, and which value it is on an ASCII line.
  const fields = vertex.props.map((p, index) => ({ name: p.name, type: p.type, index, offset: vertex.props.slice(0, index).reduce((n, q) => n + q.type.size, 0) }));
  type Field = (typeof fields)[number];
  const field = (name: string): Field | undefined => fields.find((p) => p.name === name);
  const fx = field("x");
  const fy = field("y");
  const fz = field("z");
  if (!fx || !fy || !fz) throw bad("the PLY vertex element needs x, y and z properties.");
  const red = field("red");
  const green = field("green");
  const blue = field("blue");
  const rgb: readonly [Field, Field, Field] | null = red && green && blue ? [red, green, blue] : null;
  if (rgb?.some((p) => p.type.colorBits === null)) throw bad("the PLY red, green and blue properties must be uchar, ushort, float or double.");
  const before = elements.slice(0, vertexAt);
  const colorByte = (type: PlyType, v: number): number => {
    if (type.colorBits === 8) return v;
    if (type.colorBits === 16) return v >> 8;
    return Math.round(Math.min(1, Math.max(0, v)) * 255);
  };
  const headerMin: Triple = [Infinity, Infinity, Infinity];
  const headerMax: Triple = [-Infinity, -Infinity, -Infinity];
  const sampler = new VoxelSampler(link, limits);
  const add = (x: number, y: number, z: number, record: number, index: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw bad(`PLY vertex ${index + 1} has a coordinate that isn't a finite number.`);
    if (x < headerMin[0]) headerMin[0] = x;
    if (y < headerMin[1]) headerMin[1] = y;
    if (z < headerMin[2]) headerMin[2] = z;
    if (x > headerMax[0]) headerMax[0] = x;
    if (y > headerMax[1]) headerMax[1] = y;
    if (z > headerMax[2]) headerMax[2] = z;
    sampler.add(x, y, z, record);
  };
  let sample: ReturnType<VoxelSampler["finish"]>;
  if (encoding === "binary_little_endian") {
    const h = view(bytes);
    const sizeOf = (e: PlyElement) => e.props.reduce((n, p) => n + p.type.size, 0);
    let at = dataAt;
    for (const e of before) {
      if (e.props.some((p) => p.list)) throw bad(`the PLY element ${e.name.slice(0, 40)} before the vertices has a list property, so the vertices can't be found.`);
      at += e.count * sizeOf(e);
    }
    const size = sizeOf(vertex);
    if (size === 0 || at + vertex.count * size > bytes.byteLength) throw new ScanReadError(`Point cloud ${link.id} ends before its last point.`);
    const value = (p: Field, record: number) => p.type.read(h, record + p.offset);
    for (let i = 0, record = at; i < vertex.count; i++, record += size) add(value(fx, record), value(fy, record), value(fz, record), record, i);
    sample = sampler.finish(rgb ? (record) => [colorByte(rgb[0].type, value(rgb[0], record)), colorByte(rgb[1].type, value(rgb[1], record)), colorByte(rgb[2].type, value(rgb[2], record))] : null);
  } else {
    let at = dataAt;
    // The next line that isn't blank, as [start, end) byte offsets, or null at the end of the file.
    const nextLine = (): readonly [number, number] | null => {
      while (at < bytes.byteLength) {
        const nl = bytes.indexOf(10, at);
        const end = nl < 0 ? bytes.byteLength : nl;
        const start = at;
        at = end + 1;
        for (let i = start; i < end; i++) {
          const c = bytes[i] ?? 0;
          if (c !== 32 && c !== 9 && c !== 13) return [start, end];
        }
      }
      return null;
    };
    const values = (start: number, end: number, index: number): number[] => {
      if (end - start > PLY_LINE_BYTES) throw bad(`PLY vertex ${index + 1} is on a line over ${PLY_LINE_BYTES} bytes.`);
      const tokens = String.fromCharCode(...bytes.subarray(start, end)).trim().split(/\s+/);
      if (tokens.length !== fields.length) throw bad(`PLY vertex ${index + 1} has ${tokens.length} values; the header lists ${fields.length}.`);
      if (!tokens.every((t) => PLY_NUMBER.test(t))) throw bad(`PLY vertex ${index + 1} has a value that isn't a number.`);
      return tokens.map(Number);
    };
    const of = (v: readonly number[], p: Field) => v[p.index] ?? Number.NaN;
    const colorOk = (p: Field, v: number) => p.type.colorBits === 0 ? Number.isFinite(v) : Number.isInteger(v) && v >= 0 && v < 2 ** (p.type.colorBits ?? 0);
    for (const e of before) for (let i = 0; i < e.count; i++) if (!nextLine()) throw new ScanReadError(`Point cloud ${link.id} ends before its last point.`);
    for (let i = 0; i < vertex.count; i++) {
      const line = nextLine();
      if (!line) throw new ScanReadError(`Point cloud ${link.id} ends before its last point.`);
      const v = values(line[0], line[1], i);
      if (rgb && !rgb.every((p) => colorOk(p, of(v, p)))) throw bad(`PLY vertex ${i + 1} has a colour out of its type's range.`);
      add(of(v, fx), of(v, fy), of(v, fz), line[0], i);
    }
    sample = sampler.finish(rgb ? (record) => {
      const nl = bytes.indexOf(10, record);
      const v = values(record, nl < 0 ? bytes.byteLength : nl, 0);
      return [colorByte(rgb[0].type, of(v, rgb[0])), colorByte(rgb[1].type, of(v, rgb[1])), colorByte(rgb[2].type, of(v, rgb[2]))];
    } : null);
  }
  return {
    linkId: link.id, label: link.label, digest: link.digest, format: "ply", version, pointFormat: null, encoding,
    units: link.units, basis: link.basis, synthetic: link.synthetic === true,
    crs: { records: [], wkt: null, interpreted: false },
    pointCount: vertex.count, headerBounds: { min: headerMin, max: headerMax }, ...sample,
  };
}

/**
 * Writes a LAS 1.2 file (point format 0 or 2 with sRGB bytes) from points in metres: for tests and the Showcase's synthetic scan. The
 * coordinates are kept to the millimetre (scale 0.001). No coordinate system record is written.
 */
export function writeLas12(pointsM: readonly (readonly [number, number, number])[], options: { readonly generator?: string; readonly colorsRgb?: readonly number[] } = {}): Uint8Array {
  const header = 227;
  const { colorsRgb } = options;
  if (colorsRgb && (colorsRgb.length !== pointsM.length * 3 || colorsRgb.some(c => !Number.isInteger(c) || c < 0 || c > 255))) {
    throw new RangeError("Supply one RGB triple of bytes per point.");
  }
  const record = colorsRgb ? 26 : 20;
  const out = new Uint8Array(header + pointsM.length * record);
  const v = new DataView(out.buffer);
  out.set([76, 65, 83, 70], 0); // LASF
  v.setUint8(24, 1);
  v.setUint8(25, 2);
  const ascii = (at: number, text: string, width: number) => { for (let i = 0; i < Math.min(width, text.length); i++) out[at + i] = text.charCodeAt(i) & 0x7f; };
  ascii(26, "MutinyBIM", 32);
  ascii(58, options.generator ?? "MutinyBIM writeLas12", 32);
  v.setUint16(94, header, true);
  v.setUint32(96, header, true);
  v.setUint32(100, 0, true);
  v.setUint8(104, colorsRgb ? 2 : 0);
  v.setUint16(105, record, true);
  v.setUint32(107, pointsM.length, true);
  v.setUint32(111, pointsM.length, true);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of pointsM) for (let a = 0; a < 3; a++) { min[a] = Math.min((min[a] ?? 0), (p[a] ?? 0)); max[a] = Math.max((max[a] ?? 0), (p[a] ?? 0)); }
  if (!pointsM.length) { min.fill(0); max.fill(0); }
  [131, 139, 147].forEach((at) => v.setFloat64(at, 0.001, true));
  [155, 163, 171].forEach((at) => v.setFloat64(at, 0, true));
  v.setFloat64(179, (max[0] ?? 0), true); v.setFloat64(187, (min[0] ?? 0), true);
  v.setFloat64(195, (max[1] ?? 0), true); v.setFloat64(203, (min[1] ?? 0), true);
  v.setFloat64(211, (max[2] ?? 0), true); v.setFloat64(219, (min[2] ?? 0), true);
  pointsM.forEach((p, i) => {
    const at = header + i * record;
    v.setInt32(at, Math.round(p[0] * 1000), true);
    v.setInt32(at + 4, Math.round(p[1] * 1000), true);
    v.setInt32(at + 8, Math.round(p[2] * 1000), true);
    if (colorsRgb) {
      for (let c = 0; c < 3; c++) v.setUint16(at + 20 + 2 * c, (colorsRgb[i * 3 + c] ?? 0) * 257, true);
    }
  });
  return out;
}

/**
 * Writes a PLY 1.0 point cloud from points in metres: for tests and the Showcase's synthetic scan. The vertices are
 * `float` x, y, z (or `double`), with `uchar` red, green, blue when colours are given. No faces are written.
 */
export function writePly(
  pointsM: readonly (readonly [number, number, number])[],
  options: { readonly encoding?: PlyEncoding; readonly type?: "float" | "double"; readonly colorsRgb?: readonly number[]; readonly comment?: string } = {},
): Uint8Array {
  const { colorsRgb } = options;
  if (colorsRgb && (colorsRgb.length !== pointsM.length * 3 || colorsRgb.some(c => !Number.isInteger(c) || c < 0 || c > 255))) {
    throw new RangeError("Supply one RGB triple of bytes per point.");
  }
  const encoding = options.encoding ?? "binary_little_endian";
  const type = options.type ?? "float";
  const header = [
    "ply",
    `format ${encoding} 1.0`,
    ...(options.comment ? [`comment ${options.comment.replace(/[^\x20-\x7e]/g, " ")}`] : []),
    `element vertex ${pointsM.length}`,
    ...["x", "y", "z"].map((a) => `property ${type} ${a}`),
    ...(colorsRgb ? ["red", "green", "blue"].map((c) => `property uchar ${c}`) : []),
    "end_header",
    "",
  ].join("\n");
  if (encoding === "ascii") {
    const body = pointsM.map((p, i) => [...p, ...(colorsRgb ? colorsRgb.slice(i * 3, i * 3 + 3) : [])].join(" ")).join("\n");
    return new TextEncoder().encode(`${header}${body}\n`);
  }
  const head = new TextEncoder().encode(header);
  const size = (type === "float" ? 12 : 24) + (colorsRgb ? 3 : 0);
  const out = new Uint8Array(head.byteLength + pointsM.length * size);
  out.set(head, 0);
  const v = new DataView(out.buffer);
  pointsM.forEach((p, i) => {
    let at = head.byteLength + i * size;
    for (let a = 0; a < 3; a++) {
      if (type === "float") { v.setFloat32(at, p[a] ?? 0, true); at += 4; } else { v.setFloat64(at, p[a] ?? 0, true); at += 8; }
    }
    if (colorsRgb) for (let c = 0; c < 3; c++) v.setUint8(at + c, colorsRgb[i * 3 + c] ?? 0);
  });
  return out;
}
