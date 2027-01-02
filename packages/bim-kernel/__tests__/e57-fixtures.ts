/**
 * A test-only E57 writer: just enough of the format to make fixtures for `readE57`. Pages of 1020 content bytes and a
 * big-endian CRC-32C, a 48-byte header, one compressed-vector section per scan (float or bit-packed fields, split over
 * packets of at most `packetBytes`), and the XML at the end. Options let a test break one thing at a time.
 */
import { crc32c } from "../src";

export type E57Coord =
  | { readonly kind: "float"; readonly precision?: "single" | "double" }
  | { readonly kind: "scaled"; readonly scale: number; readonly min?: number | bigint; readonly max?: number | bigint };

export interface E57ScanSpec {
  readonly name?: string;
  /** Points in the scan's own frame, metres. */
  readonly points: readonly (readonly [number, number, number])[];
  readonly coord?: E57Coord;
  /** 0 to 255 bytes, one triple a point. */
  readonly colorsRgb?: readonly number[];
  /** Per point; 0 is valid. */
  readonly invalid?: readonly number[];
  readonly intensity?: boolean;
  readonly pose?: { readonly rotation: readonly [number, number, number, number]; readonly translation: readonly [number, number, number] };
  /** Write spherical fields only, in place of cartesian ones. */
  readonly sphericalOnly?: boolean;
  /** A codec element to write in `codecs`. */
  readonly codec?: string;
  /** Overrides the record count written in the XML. */
  readonly recordCount?: number;
}

export interface E57FileSpec {
  readonly scans: readonly E57ScanSpec[];
  readonly packetBytes?: number;
  readonly major?: number;
  readonly coordinateMetadata?: string;
}

interface Field {
  readonly name: string;
  readonly xml: string;
  /** Encodes n values into a byte stream. */
  readonly bytes: Uint8Array;
}

function floats(values: readonly number[], single: boolean): Uint8Array {
  const out = new Uint8Array(values.length * (single ? 4 : 8));
  const v = new DataView(out.buffer);
  values.forEach((x, i) => (single ? v.setFloat32(i * 4, x, true) : v.setFloat64(i * 8, x, true)));
  return out;
}

/** Bit-packs `raw - min` least significant bit first. */
function bitpack(raw: readonly number[], min: number | bigint, max: number | bigint): Uint8Array {
  const span = BigInt(max) - BigInt(min);
  const bits = span === 0n ? 0 : span.toString(2).length;
  const out = new Uint8Array(Math.ceil((raw.length * bits) / 8));
  let p = 0;
  for (const r of raw) {
    const value = BigInt(r) - BigInt(min);
    if (value < 0n || value > span) throw new RangeError(`value ${r} outside ${min}..${max}`);
    for (let b = 0; b < bits; b++, p++) if ((value >> BigInt(b)) & 1n) out[p >> 3] = (out[p >> 3] ?? 0) | (1 << (p & 7));
  }
  return out;
}

function fieldsOf(scan: E57ScanSpec): Field[] {
  const coord = scan.coord ?? { kind: "float" };
  const axis = (name: string, values: number[]): Field => {
    if (coord.kind === "float") {
      const precision = coord.precision ?? "double";
      return { name, xml: `<${name} type="Float" precision="${precision}"/>`, bytes: floats(values, precision === "single") };
    }
    const raw = values.map((x) => Math.round(x / coord.scale));
    const min = coord.min ?? Math.min(...raw);
    const max = coord.max ?? Math.max(...raw);
    return { name, xml: `<${name} type="ScaledInteger" minimum="${min}" maximum="${max}" scale="${coord.scale}" offset="0"/>`, bytes: bitpack(raw, min, max) };
  };
  const integer = (name: string, values: readonly number[], min: number, max: number): Field =>
    ({ name, xml: `<${name} type="Integer" minimum="${min}" maximum="${max}"/>`, bytes: bitpack(values, min, max) });
  const fields: Field[] = [];
  if (scan.sphericalOnly) {
    fields.push({ name: "sphericalRange", xml: `<sphericalRange type="Float"/>`, bytes: floats(scan.points.map((p) => Math.hypot(...p)), false) });
    fields.push({ name: "sphericalAzimuth", xml: `<sphericalAzimuth type="Float"/>`, bytes: floats(scan.points.map((p) => Math.atan2(p[1], p[0])), false) });
  } else {
    fields.push(axis("cartesianX", scan.points.map((p) => p[0])), axis("cartesianY", scan.points.map((p) => p[1])), axis("cartesianZ", scan.points.map((p) => p[2])));
  }
  // Intensity before colour, so the reader must skip a stream it doesn't use.
  if (scan.intensity) fields.push({ name: "intensity", xml: `<intensity type="Float" precision="single"/>`, bytes: floats(scan.points.map((_, i) => i / 10), true) });
  if (scan.colorsRgb) for (const [k, c] of ["colorRed", "colorGreen", "colorBlue"].entries()) fields.push(integer(c, scan.points.map((_, i) => scan.colorsRgb?.[i * 3 + k] ?? 0), 0, 255));
  if (scan.invalid) fields.push(integer("cartesianInvalidState", scan.invalid, 0, 2));
  return fields;
}

/** Splits each field's stream over packets, so no packet is over `packetBytes`. */
function section(fields: readonly Field[], packetBytes: number): { head: Uint8Array; packets: Uint8Array[] } {
  const headBytes = 6 + 2 * fields.length;
  const room = Math.max(fields.length, packetBytes - headBytes - 4);
  const share = Math.max(1, Math.floor(room / fields.length));
  const sent = fields.map(() => 0);
  const packets: Uint8Array[] = [];
  while (fields.some((f, i) => (sent[i] ?? 0) < f.bytes.length)) {
    const chunks = fields.map((f, i) => f.bytes.subarray(sent[i], Math.min(f.bytes.length, (sent[i] ?? 0) + share)));
    chunks.forEach((c, i) => (sent[i] = (sent[i] ?? 0) + c.length));
    const body = chunks.reduce((n, c) => n + c.length, 0);
    const length = Math.ceil((headBytes + body) / 4) * 4;
    const out = new Uint8Array(length);
    const v = new DataView(out.buffer);
    v.setUint8(0, 1);
    v.setUint16(2, length - 1, true);
    v.setUint16(4, fields.length, true);
    let at = headBytes;
    chunks.forEach((c, i) => { v.setUint16(6 + 2 * i, c.length, true); out.set(c, at); at += c.length; });
    packets.push(out);
  }
  return { head: new Uint8Array(32), packets };
}

const physical = (logical: number) => Math.floor(logical / 1020) * 1024 + (logical % 1020);

/** Writes an E57 file from the spec. */
export function writeE57(spec: E57FileSpec): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array(48)];
  let logical = 48;
  const scanXml: string[] = [];
  for (const [s, scan] of spec.scans.entries()) {
    const fields = fieldsOf(scan);
    const { head, packets } = section(fields, spec.packetBytes ?? 1024);
    const sectionAt = logical;
    const length = 32 + packets.reduce((n, p) => n + p.length, 0);
    const hv = new DataView(head.buffer);
    hv.setUint8(0, 1);
    hv.setBigUint64(8, BigInt(length), true);
    hv.setBigUint64(16, BigInt(physical(sectionAt + 32)), true);
    parts.push(head, ...packets);
    logical += length;
    const pose = scan.pose
      ? `<pose type="Structure"><rotation type="Structure">${["w", "x", "y", "z"].map((k, i) => `<${k} type="Float">${scan.pose?.rotation[i]}</${k}>`).join("")}</rotation>` +
        `<translation type="Structure">${["x", "y", "z"].map((k, i) => `<${k} type="Float">${scan.pose?.translation[i]}</${k}>`).join("")}</translation></pose>`
      : "";
    const codecs = scan.codec ? `<vectorChild type="Structure"><inputs type="Vector"/><${scan.codec} type="Structure"/></vectorChild>` : "";
    scanXml.push(`<vectorChild type="Structure"><guid type="String"><![CDATA[scan-${s}]]></guid>` +
      (scan.name ? `<name type="String"><![CDATA[${scan.name}]]></name>` : "") + pose +
      `<points type="CompressedVector" fileOffset="${physical(sectionAt)}" recordCount="${scan.recordCount ?? scan.points.length}">` +
      `<prototype type="Structure">${fields.map((f) => f.xml).join("")}</prototype><codecs type="Vector" allowHeterogeneousChildren="1">${codecs}</codecs></points></vectorChild>`);
  }
  const xml = new TextEncoder().encode(`<?xml version="1.0" encoding="UTF-8"?>\n<e57Root type="Structure" xmlns="http://www.astm.org/COMMIT/E57/2010-e57-v1.0">` +
    `<formatName type="String"><![CDATA[ASTM E57 3D Imaging Data File]]></formatName><versionMajor type="Integer">1</versionMajor><versionMinor type="Integer">0</versionMinor>` +
    (spec.coordinateMetadata ? `<coordinateMetadata type="String"><![CDATA[${spec.coordinateMetadata}]]></coordinateMetadata>` : "") +
    `<!-- test fixture --><data3D type="Vector" allowHeterogeneousChildren="1">${scanXml.join("")}</data3D><images2D type="Vector"/></e57Root>`);
  const xmlAt = logical;
  parts.push(xml);
  logical += xml.length;
  const content = new Uint8Array(logical);
  let at = 0;
  for (const p of parts) { content.set(p, at); at += p.length; }
  const pages = Math.ceil(logical / 1020);
  const file = new Uint8Array(pages * 1024);
  const v = new DataView(file.buffer);
  const header = new DataView(content.buffer);
  content.set(new TextEncoder().encode("ASTM-E57"), 0);
  header.setUint32(8, spec.major ?? 1, true);
  header.setUint32(12, 0, true);
  header.setBigUint64(16, BigInt(file.length), true);
  header.setBigUint64(24, BigInt(physical(xmlAt)), true);
  header.setBigUint64(32, BigInt(xml.length), true);
  header.setBigUint64(40, 1024n, true);
  for (let p = 0; p < pages; p++) {
    file.set(content.subarray(p * 1020, (p + 1) * 1020), p * 1024);
    v.setUint32(p * 1024 + 1020, crc32c(file, p * 1024, p * 1024 + 1020), false);
  }
  return file;
}
