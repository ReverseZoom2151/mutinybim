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
 * Read here: uncompressed LAS 1.2–1.4, point formats 0–10, and text point clouds (XYZ, PTS and CSV, #5279), each at
 * most 10 million points and 250 MB, sampled the same way. LAZ and E57 are not read; a host converts them outside and
 * links the uncompressed copy. A text file says even less than a LAS file: no unit, no scale, and no column names the
 * reader trusts, so its columns are the stated ones (or x, y, z first) and a row that isn't numbers refuses the file.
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

/** The file formats a link can name: uncompressed LAS, or a text file of one point a row. */
export const SCAN_FORMATS = ["las", "xyz", "pts", "csv"] as const;
export type ScanFormat = typeof SCAN_FORMATS[number];

/**
 * Which columns of a text file's rows hold a point, counted from 0, as the person linking it states them. Without it:
 * x, y, z are the first three columns, and only a PTS row of seven columns (x y z intensity r g b) has colour.
 */
export interface ScanTextColumns {
  readonly xyz: readonly [number, number, number];
  /** Red, green and blue as whole numbers 0 to 255. */
  readonly rgb?: readonly [number, number, number];
}

/** The linear unit a scan's coordinates are in, as the person linking it states it. */
export const SCAN_UNITS = ["m", "mm", "ft", "us_ft"] as const;
export type ScanUnit = typeof SCAN_UNITS[number];
const MM_PER_UNIT: Readonly<Record<ScanUnit, number>> = { m: 1000, mm: 1, ft: 304.8, us_ft: 1_200_000 / 3937 };

/**
 * How the file sits in the model, as the person linking it states it: model = turn(file × unit, rotationDeg about the
 * origin) + translation. `file_origin` is no turn and no translation (the file's origin is the model's).
 */
export type ScanBasis =
  | { readonly kind: "file_origin" }
  | { readonly kind: "stated"; readonly translationMm: { readonly x: number; readonly y: number; readonly z: number }; readonly rotationDeg: number };

/** A point cloud a host links to a model: the file by digest, and what the person stated about it. */
export interface ScanLink {
  /** The link's id, as a script names it (`reads.pointClouds`). */
  readonly id: string;
  readonly label: string;
  /** The file's content digest (`sha384:<hex>`). A host checks the bytes against it before reading. */
  readonly digest: string;
  readonly format: ScanFormat;
  readonly units: ScanUnit;
  readonly basis: ScanBasis;
  /** Text files only: the columns that hold a point. */
  readonly columns?: ScanTextColumns;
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
  /** The LAS version, or "text" for an XYZ, PTS or CSV file. */
  readonly version: string;
  /** The LAS point format; null for a text file. */
  readonly pointFormat: number | null;
  readonly units: ScanUnit;
  readonly basis: ScanBasis;
  readonly synthetic: boolean;
  readonly crs: ScanCrsCitation;
  /** Points in the file. */
  readonly pointCount: number;
  /** The file header's box, in the file's own unit and frame. A text file has no header: the box of all its rows. */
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
  if (!SCAN_FORMATS.includes(link.format)) return `Point cloud ${link.id}: only uncompressed LAS and XYZ, PTS or CSV text are read. Convert LAZ or E57 outside MutinyBIM and link the LAS copy.`;
  if (link.columns !== undefined) {
    if (link.format === "las") return `Point cloud ${link.id}: columns are stated for a text file only. A LAS file's records say where each value is.`;
    const { xyz, rgb } = link.columns ?? {};
    const all = [...(Array.isArray(xyz) ? xyz : []), ...(rgb === undefined ? [] : Array.isArray(rgb) ? rgb : [NaN])];
    if (!Array.isArray(xyz) || xyz.length !== 3 || (rgb !== undefined && (!Array.isArray(rgb) || rgb.length !== 3)) || !all.every((c) => Number.isInteger(c) && c >= 0 && c < 64) || new Set(all).size !== all.length) {
      return `Point cloud ${link.id}: state the columns as three different column numbers for x, y and z (and three for red, green and blue), counted from 0 and below 64.`;
    }
  }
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
 * Reads a linked LAS or text file into a bounded sample in model mm. The caller checked the bytes against `link.digest`.
 * Throws `ScanReadError` with the reason in words.
 */
export function readScanCloud(bytes: Uint8Array, link: ScanLink, limits: SampleLimits = {}): ScanCloud {
  const problem = scanLinkProblem(link);
  if (problem) throw new ScanReadError(problem);
  if (bytes.byteLength > SCAN_LIMITS.bytes) throw new ScanReadError(`Point cloud ${link.id} is over 250 MB. Thin it outside MutinyBIM and link the smaller copy.`);
  if (link.format !== "las") return readTextCloud(bytes, link, limits);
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

  const sampler = voxelSampler(link, limits);
  for (let i = 0, at = dataAt; i < pointCount; i++, at += length) {
    sampler.add(h.getInt32(at, true) * (scale[0] ?? 0) + (offset[0] ?? 0), h.getInt32(at + 4, true) * (scale[1] ?? 0) + (offset[1] ?? 0), h.getInt32(at + 8, true) * (scale[2] ?? 0) + (offset[2] ?? 0), at);
  }
  const rgbAt = RGB_OFFSET[rawFormat];
  // Use the high byte of each 16-bit channel. Leave near infrared and extra bytes alone.
  const { voxel, points, colorsRgb, min, max } = sampler.finish(rgbAt === undefined ? null : (record) => [h.getUint8(record + rgbAt + 1), h.getUint8(record + rgbAt + 3), h.getUint8(record + rgbAt + 5)]);
  return {
    linkId: link.id, label: link.label, digest: link.digest, format: "las", version: `1.${minor}`, pointFormat: rawFormat,
    units: link.units, basis: link.basis, synthetic: link.synthetic === true,
    crs: { records, wkt, interpreted: false },
    pointCount, headerBounds: { min: headerMin, max: headerMax }, voxelMm: voxel, boundsMm: { min, max }, points,
    ...(colorsRgb ? { colorsRgb } : {}),
  };
}

type SampleLimits = { readonly samplePoints?: number; readonly voxelMm?: number };
type Box = [number, number, number];

/**
 * The sample every format shares: each point turned and moved as stated, then one point kept per voxel, the first
 * the file lists; the voxel doubles until the sample fits. `tag` is the format's handle on a point's colour.
 */
function voxelSampler(link: ScanLink, limits: SampleLimits) {
  const unit = MM_PER_UNIT[link.units];
  const basis = link.basis;
  const turn = basis.kind === "stated" ? (basis.rotationDeg * Math.PI) / 180 : 0;
  const cos = Math.cos(turn);
  const sin = Math.sin(turn);
  const tx = basis.kind === "stated" ? basis.translationMm.x : 0;
  const ty = basis.kind === "stated" ? basis.translationMm.y : 0;
  const tz = basis.kind === "stated" ? basis.translationMm.z : 0;
  const cap = Math.max(100, Math.min(SCAN_LIMITS.samplePoints, Math.floor(limits.samplePoints ?? SCAN_LIMITS.samplePoints)));
  let voxel = Math.max(SCAN_LIMITS.minVoxelMm, limits.voxelMm ?? 20);
  // Retain each point's tag through every grid change. Only the final representatives need colour decoding.
  type Sample = [x: number, y: number, z: number, tag: number];
  let kept = new Map<string, Sample>();
  const keyOf = (x: number, y: number, z: number) => `${Math.floor(x / voxel)},${Math.floor(y / voxel)},${Math.floor(z / voxel)}`;
  const rebucket = () => {
    voxel *= 2;
    const next = new Map<string, Sample>();
    for (const p of kept.values()) {
      const k = keyOf(p[0], p[1], p[2]);
      if (!next.has(k)) next.set(k, p);
    }
    kept = next;
  };
  return {
    /** A point in the file's own unit and frame. */
    add(fileX: number, fileY: number, fileZ: number, tag: number) {
      const fx = fileX * unit;
      const fy = fileY * unit;
      const x = fx * cos - fy * sin + tx;
      const y = fx * sin + fy * cos + ty;
      const z = fileZ * unit + tz;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || Math.abs(x) > SCAN_LIMITS.extentMm || Math.abs(y) > SCAN_LIMITS.extentMm || Math.abs(z) > SCAN_LIMITS.extentMm) {
        throw new ScanReadError(`Point cloud ${link.id} lands more than 100 km from the model origin under the stated unit and basis. State a translation that brings it to the model.`);
      }
      const k = keyOf(x, y, z);
      if (!kept.has(k)) {
        kept.set(k, [x, y, z, tag]);
        while (kept.size > cap) rebucket();
      }
    },
    finish(colourOf: ((tag: number) => readonly [number, number, number]) | null) {
      const colorsRgb: number[] = [];
      const points: number[] = [];
      const min: Box = [Infinity, Infinity, Infinity];
      const max: Box = [-Infinity, -Infinity, -Infinity];
      for (const p of kept.values()) {
        if (colourOf) colorsRgb.push(...colourOf(p[3]));
        for (let axis = 0; axis < 3; axis++) {
          const v = Math.round((p[axis] ?? 0) * 10) / 10;
          points.push(v);
          if (v < (min[axis] ?? 0)) min[axis] = v;
          if (v > (max[axis] ?? 0)) max[axis] = v;
        }
      }
      return { voxel, points, colorsRgb: colourOf ? colorsRgb : null, min, max };
    },
  };
}

/** The longest row a text file may have, in characters. */
const TEXT_ROW_CHARS = 1024;
const TEXT_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Reads an XYZ, PTS or CSV text file: one point a row. Blank lines and lines starting `#` or `//` are skipped, and in
 * an XYZ or CSV file one heading row before the first point. A PTS file starts with its point count, and may repeat
 * a count before each further scan; each count must match that scan. XYZ and PTS rows split on spaces, tabs or
 * commas; a CSV file on the first comma, semicolon or tab its first row has. Numbers use a decimal point. Any other
 * row (too few columns, a value that isn't a number, a colour that isn't a whole 0 to 255) refuses the file, with its
 * line number: a file that reads wrong is never half read.
 */
function readTextCloud(bytes: Uint8Array, link: ScanLink, limits: SampleLimits): ScanCloud {
  const fail = (why: string): never => { throw new ScanReadError(`Point cloud ${link.id}: ${why}`); };
  if (bytes.indexOf(0) >= 0) fail(`this is not a ${link.format.toUpperCase()} text file (it holds a zero byte). Link a LAS file as format las.`);
  // Latin-1 keeps one character a byte. A byte above 127 in a value fails the number check below.
  const text = new TextDecoder("latin1").decode(bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes);
  const stated = link.columns;
  const xyzCols: readonly number[] = stated?.xyz ?? [0, 1, 2];
  let rgbCols: readonly number[] | null = stated?.rgb ?? null;
  let split: ((row: string) => string[]) | null = link.format === "csv" ? null : (row) =>
    // Only whitespace collapses. Keep empty comma fields so that later columns cannot slide into a coordinate.
    row.includes(",") ? row.split(",").map((field) => field.trim()) : row.split(/\s+/);
  let seenPoint = false;
  let heading = false;
  let ptsDeclared = link.format === "pts" ? -1 : 0;
  let count = 0;
  const min: Box = [Infinity, Infinity, Infinity];
  const max: Box = [-Infinity, -Infinity, -Infinity];
  const sampler = voxelSampler(link, limits);
  let line = 0;
  for (let at = 0; at < text.length;) {
    const end = text.indexOf("\n", at);
    const stop = end < 0 ? text.length : end;
    line++;
    const rowEnd = stop > at && text[stop - 1] === "\r" ? stop - 1 : stop;
    if (rowEnd - at > TEXT_ROW_CHARS) fail(`line ${line} is longer than ${TEXT_ROW_CHARS} characters. Each row holds one point.`);
    const raw = text.slice(at, rowEnd);
    const trimmed = raw.trim();
    // Tabs can delimit CSV columns. Trim fields after splitting to keep empty leading and trailing cells.
    const row = link.format === "csv" ? raw : trimmed;
    at = stop + 1;
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) continue;
    if (!split) {
      const delimiter = [",", ";", "\t"].map((d) => ({ d, i: row.indexOf(d) })).filter((c) => c.i >= 0).sort((a, b) => a.i - b.i)[0]?.d;
      if (!delimiter) fail(`line ${line} has no comma, semicolon or tab between its values.`);
      split = (r) => r.split(delimiter as string).map((f) => f.trim());
    }
    const fields = split(row);
    if (link.format === "pts" && fields.length === 1 && /^\d+$/.test(fields[0] ?? "")) {
      if (ptsDeclared >= 0 && count !== ptsDeclared) fail(`line ${line}: the preceding PTS scan's point count does not match its rows.`);
      ptsDeclared = Math.max(ptsDeclared, 0) + Number(fields[0]);
      if (ptsDeclared > SCAN_LIMITS.points) fail("link a file with 1 to 10,000,000 points.");
      continue;
    }
    if (ptsDeclared < 0) fail(`line ${line}: a PTS file starts with its point count.`);
    if (!seenPoint) {
      seenPoint = true;
      // Only skip a heading when all three coordinate columns hold labels. One missing
      // or non-numeric first coordinate must not silently discard the first point.
      if (link.format !== "pts" && !heading && xyzCols.every((index) => {
        const label = fields[index] ?? "";
        return /^\p{L}/u.test(label) && !/^(?:nan|inf(?:inity)?)$/i.test(label);
      })) {
        heading = true;
        seenPoint = false;
        continue;
      }
      if (!stated && link.format === "pts" && fields.length === 7) rgbCols = [4, 5, 6];
    }
    const wanted = Math.max(...xyzCols, ...(rgbCols ?? [])) + 1;
    if (fields.length < wanted) fail(`line ${line} has ${fields.length} values; each row needs at least ${wanted}.`);
    const xyz = xyzCols.map((c) => {
      const f = fields[c] ?? "";
      return TEXT_NUMBER.test(f) ? Number(f) : fail(`line ${line}: ${JSON.stringify(f.slice(0, 40))} is not a number. Use a decimal point, not a comma.`);
    });
    if (++count > SCAN_LIMITS.points) fail("link a file with 1 to 10,000,000 points.");
    let tag = -1;
    if (rgbCols) {
      const rgb = rgbCols.map((c) => {
        const f = fields[c] ?? "";
        const v = /^\d{1,3}$/.test(f) ? Number(f) : -1;
        return v >= 0 && v <= 255 ? v : fail(`line ${line}: colour ${JSON.stringify(f.slice(0, 40))} is not a whole number from 0 to 255.`);
      });
      tag = ((rgb[0] ?? 0) << 16) | ((rgb[1] ?? 0) << 8) | (rgb[2] ?? 0);
    }
    for (let axis = 0; axis < 3; axis++) {
      const v = xyz[axis] ?? 0;
      if (v < (min[axis] ?? 0)) min[axis] = v;
      if (v > (max[axis] ?? 0)) max[axis] = v;
    }
    sampler.add(xyz[0] ?? 0, xyz[1] ?? 0, xyz[2] ?? 0, tag);
  }
  if (count < 1) fail("the file has no point rows.");
  if (link.format === "pts" && ptsDeclared !== count) fail(`the file's point count says ${ptsDeclared} and it has ${count} rows.`);
  const sample = sampler.finish(rgbCols ? (tag) => [(tag >> 16) & 255, (tag >> 8) & 255, tag & 255] : null);
  return {
    linkId: link.id, label: link.label, digest: link.digest, format: link.format, version: "text", pointFormat: null,
    units: link.units, basis: link.basis, synthetic: link.synthetic === true,
    crs: { records: [], wkt: null, interpreted: false },
    pointCount: count, headerBounds: { min, max }, voxelMm: sample.voxel, boundsMm: { min: sample.min, max: sample.max }, points: sample.points,
    ...(sample.colorsRgb ? { colorsRgb: sample.colorsRgb } : {}),
  };
}

/**
 * Writes points in metres as an XYZ text file, one `x y z` row each (with `r g b` when colours are given), kept to
 * `decimals` places: for tests and the Showcase's synthetic scan.
 */
export function writeXyzText(pointsM: readonly (readonly [number, number, number])[], options: { readonly decimals?: number; readonly scale?: number; readonly colorsRgb?: readonly number[] } = {}): Uint8Array {
  const { colorsRgb, decimals = 3, scale = 1 } = options;
  if (colorsRgb && colorsRgb.length !== pointsM.length * 3) throw new RangeError("Supply one RGB triple of bytes per point.");
  const rows = pointsM.map((p, i) => {
    const xyz = p.map((v) => (v * scale).toFixed(decimals)).join(" ");
    return colorsRgb ? `${xyz} ${colorsRgb.slice(i * 3, i * 3 + 3).join(" ")}` : xyz;
  });
  return new TextEncoder().encode(`${rows.join("\n")}\n`);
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
