/**
 * An E57 reader (#5279, slice 3), written from the public structure of ASTM E2807 files. It knows nothing of links,
 * units or samples: it checks the pages, reads the XML section, decodes each scan's point records and hands every
 * valid cartesian point, after its scan's pose, to a callback in the file's frame (metres, as the format defines).
 * `readScanCloud` turns those points into a link's bounded sample.
 *
 * The file, as read here:
 * - Physical pages of 1024 bytes: 1020 bytes of content, then a CRC-32C of them (stored big-endian). Every page this
 *   reader touches is checked. Offsets in the header and the XML are physical; lengths are of content.
 * - A 48-byte header on the first page: the signature `ASTM-E57`, the version, the file's length, where the XML is and
 *   how long it is, and the page size.
 * - The XML section: `e57Root`, with `data3D`, a vector of scans. Each scan has an optional `pose` (a unit rotation
 *   quaternion and a translation, taking the scan's own frame to the file's) and `points`, a compressed vector.
 * - A compressed vector's binary section: a 32-byte section header, then packets. A data packet carries one buffer per
 *   field of the record prototype, in the prototype's order. Each field's buffers, joined across packets, are that
 *   field's stream: floats as 4 or 8 little-endian bytes, integers and scaled integers bit-packed least significant bit
 *   first, each value less the field's minimum, in just enough bits for the field's range (none for a constant).
 *
 * Read: cartesian x, y and z as float, integer or scaled integer; `cartesianInvalidState` (points that aren't 0 are
 * left out); colour, scaled to bytes by the scan's `colorLimits` or the fields' own range, with `isColorInvalid`
 * points grey; any number of scans, each with its pose. Other fields (intensity, time, row and column, return) are
 * read past. Refused in words, never guessed: see `E57_NOT_READ`.
 */

/** What this reader leaves out, and says so when a file needs it. */
export const E57_NOT_READ = [
  "scans that hold spherical coordinates only (range, azimuth, elevation)",
  "codecs other than bit packing",
  "E57 versions other than 1.x, and page sizes other than 1024 bytes",
  "string fields and nested vectors in the point prototype",
  "2D images, intensity values and vendor extensions (read past, not kept)",
] as const;

/** Why an E57 file can't be read, in words. `readScanCloud` prefixes the link's id. */
export class E57FormatError extends Error {
  override readonly name = "E57FormatError";
}

/** A scan in an E57 file, as read: what it held and how it was placed. */
export interface E57ScanRead {
  readonly name: string | null;
  /** Point records in the scan, valid or not. */
  readonly records: number;
  /** Points handed on: records whose cartesian coordinates are valid. */
  readonly points: number;
  /** How its x coordinate is stored. */
  readonly coordinates: "float" | "integer" | "scaled_integer";
  readonly color: boolean;
  readonly intensity: boolean;
  /** The pose as written: rotation w, x, y, z and translation in metres. Null when the scan has none. */
  readonly pose: { readonly rotation: readonly [number, number, number, number]; readonly translationM: readonly [number, number, number] } | null;
}

export interface E57Read {
  readonly version: string;
  /** The root's `coordinateMetadata` text as written (first 400 characters), or null. Never interpreted. */
  readonly coordinateMetadata: string | null;
  readonly scans: readonly E57ScanRead[];
  /** Point records in the file, valid or not. */
  readonly records: number;
}

/**
 * A valid point in the file's frame, metres, after its scan's pose. `rgb` is red, green and blue bytes packed as
 * `r << 16 | g << 8 | b`, or -1 for a scan without colour.
 */
export type E57PointSink = (x: number, y: number, z: number, rgb: number) => void;

const PAGE = 1024;
const PAYLOAD = 1020;

let crcTable: Uint32Array | null = null;
/** CRC-32C (Castagnoli, reflected 0x82F63B78) of `bytes[start, end)`. */
export function crc32c(bytes: Uint8Array, start = 0, end = bytes.length): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (let i = start; i < end; i++) crc = (crcTable[(crc ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// --- XML: the subset an E57 section uses (elements, attributes, text, CDATA, comments). No DTDs or entities beyond the five.

interface XmlNode {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: XmlNode[];
  text: string;
}

const ENTITY: Readonly<Record<string, string>> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]{1,6}|#[0-9]{1,7}|[a-z]{2,4});/g, (whole, ent: string) => {
    if (ent.startsWith("#")) {
      const code = ent[1] === "x" ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITY[ent] ?? whole;
  });
}

function parseXml(src: string): XmlNode {
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  let nodes = 0;
  let i = 0;
  const bad = (what: string): never => { throw new E57FormatError(`its XML section is not well formed (${what}).`); };
  while (i < src.length) {
    const lt = src.indexOf("<", i);
    const textEnd = lt < 0 ? src.length : lt;
    if (textEnd > i) {
      const top = stack[stack.length - 1];
      const text = src.slice(i, textEnd);
      if (top) top.text += unescapeXml(text);
      else if (text.trim()) bad("text outside the root");
    }
    if (lt < 0) break;
    if (src.startsWith("<?", lt)) { const e = src.indexOf("?>", lt); if (e < 0) bad("an open declaration"); i = e + 2; continue; }
    if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt); if (e < 0) bad("an open comment"); i = e + 3; continue; }
    if (src.startsWith("<![CDATA[", lt)) {
      const e = src.indexOf("]]>", lt);
      const top = stack[stack.length - 1];
      if (e < 0 || !top) bad("CDATA outside an element");
      else top.text += src.slice(lt + 9, e);
      i = e + 3;
      continue;
    }
    if (src.startsWith("<!", lt)) bad("a DTD, which E57 doesn't use");
    const gt = src.indexOf(">", lt);
    if (gt < 0) bad("an open tag");
    const tag = src.slice(lt + 1, gt);
    i = gt + 1;
    if (tag.startsWith("/")) {
      const open = stack.pop();
      if (!open || open.name !== tag.slice(1).trim()) bad(`a stray </${tag.slice(1).trim()}>`);
      continue;
    }
    const selfClosing = tag.endsWith("/");
    const body = selfClosing ? tag.slice(0, -1) : tag;
    const m = /^([A-Za-z_][\w.:-]*)/.exec(body);
    if (!m?.[1]) { bad("a tag without a name"); break; }
    const attrs: Record<string, string> = Object.create(null) as Record<string, string>;
    const attrRe = /([A-Za-z_][\w.:-]*)\s*=\s*("([^"]*)"|'([^']*)')/g;
    const rest = body.slice(m[1].length);
    if (rest.replace(attrRe, "").trim()) bad(`an attribute of <${m[1]}>`);
    for (const a of rest.matchAll(attrRe)) if (a[1]) attrs[a[1]] = unescapeXml(a[3] ?? a[4] ?? "");
    const node: XmlNode = { name: m[1], attrs, children: [], text: "" };
    if (++nodes > 200_000 || stack.length >= 64) throw new E57FormatError("its XML section is deeper or larger than this reader takes.");
    const parent = stack[stack.length - 1];
    if (parent) parent.children.push(node);
    else if (root) bad("a second root");
    else root = node;
    if (!selfClosing) stack.push(node);
  }
  if (stack.length || !root) bad("an unclosed element");
  return root as XmlNode;
}

const child = (node: XmlNode | undefined, name: string) => node?.children.find((c) => c.name === name);
const typeOf = (node: XmlNode) => node.attrs.type ?? "";

function bigAttr(node: XmlNode, key: string, fallback: bigint, what: string): bigint {
  const raw = node.attrs[key];
  if (raw === undefined) return fallback;
  if (!/^\s*[-+]?\d{1,20}\s*$/.test(raw)) throw new E57FormatError(`${what} has a ${key} that is not an integer.`);
  return BigInt(raw.trim().replace(/^\+/, ""));
}

function numberAttr(node: XmlNode, key: string, fallback: number, what: string): number {
  const raw = node.attrs[key];
  if (raw === undefined) return fallback;
  const v = Number(raw);
  if (!raw.trim() || !Number.isFinite(v)) throw new E57FormatError(`${what} has a ${key} that is not a finite number.`);
  return v;
}

function countAttr(node: XmlNode, key: string, what: string): number {
  const v = bigAttr(node, key, -1n, what);
  if (v < 0n || v > BigInt(Number.MAX_SAFE_INTEGER)) throw new E57FormatError(`${what} needs a ${key} from 0 up.`);
  return Number(v);
}

const INT_MIN = -(2n ** 63n);
const INT_MAX = 2n ** 63n - 1n;

/** A number-valued element (Float, Integer or ScaledInteger) as its value; `fallback` when absent. */
function elementNumber(node: XmlNode | undefined, fallback: number, what: string): number {
  if (!node) return fallback;
  const text = node.text.trim();
  const t = typeOf(node);
  if (t !== "Float" && t !== "Integer" && t !== "ScaledInteger") throw new E57FormatError(`${what} is not a number.`);
  const raw = text ? Number(text) : 0;
  if (!Number.isFinite(raw)) throw new E57FormatError(`${what} is not a finite number.`);
  if (t !== "ScaledInteger") return raw;
  return raw * numberAttr(node, "scale", 1, what) + numberAttr(node, "offset", 0, what);
}

// --- A field's stream, fed packet by packet.

type FieldSpec =
  | { readonly kind: "float"; readonly bytes: 4 | 8; readonly min: number | null; readonly max: number | null }
  | { readonly kind: "int"; readonly bits: number; readonly min: bigint; readonly max: bigint; readonly scale: number; readonly offset: number; readonly scaled: boolean }
  | { readonly kind: "other"; readonly type: string };

function fieldSpec(node: XmlNode, what: string): FieldSpec {
  const t = typeOf(node);
  if (t === "Float") {
    const precision = node.attrs.precision ?? "double";
    if (precision !== "single" && precision !== "double") throw new E57FormatError(`${what} has precision ${JSON.stringify(precision)}.`);
    const min = node.attrs.minimum === undefined ? null : numberAttr(node, "minimum", 0, what);
    const max = node.attrs.maximum === undefined ? null : numberAttr(node, "maximum", 0, what);
    return { kind: "float", bytes: precision === "single" ? 4 : 8, min, max };
  }
  if (t === "Integer" || t === "ScaledInteger") {
    const min = bigAttr(node, "minimum", INT_MIN, what);
    const max = bigAttr(node, "maximum", INT_MAX, what);
    if (min > max || min < INT_MIN || max > INT_MAX) throw new E57FormatError(`${what} has a minimum above its maximum, or outside 64 bits.`);
    const scale = t === "ScaledInteger" ? numberAttr(node, "scale", 1, what) : 1;
    const offset = t === "ScaledInteger" ? numberAttr(node, "offset", 0, what) : 0;
    if (scale === 0) throw new E57FormatError(`${what} has a scale of 0.`);
    return { kind: "int", bits: (max - min).toString(2).length - (max === min ? 1 : 0), min, max, scale, offset, scaled: t === "ScaledInteger" };
  }
  return { kind: "other", type: t || "untyped" };
}

class FieldStream {
  private buf = new Uint8Array(0);
  private bit = 0;
  private view = new DataView(this.buf.buffer);
  private readonly minNumber: number;
  private readonly wide: boolean;
  constructor(private readonly spec: Extract<FieldSpec, { kind: "float" | "int" }>) {
    this.minNumber = spec.kind === "int" ? Number(spec.min) : 0;
    this.wide = spec.kind === "int" && (spec.bits > 53 || !Number.isSafeInteger(this.minNumber) || !Number.isSafeInteger(Number(spec.max)));
  }
  push(chunk: Uint8Array): void {
    if (!chunk.length) return;
    const keep = this.buf.subarray(this.bit >> 3);
    const next = new Uint8Array(keep.length + chunk.length);
    next.set(keep, 0);
    next.set(chunk, keep.length);
    this.buf = next;
    this.bit &= 7;
    this.view = new DataView(next.buffer);
  }
  available(): number {
    const bits = this.buf.length * 8 - this.bit;
    if (this.spec.kind === "float") return Math.floor(bits / (this.spec.bytes * 8));
    return this.spec.bits === 0 ? Infinity : Math.floor(bits / this.spec.bits);
  }
  next(): number {
    const s = this.spec;
    if (s.kind === "float") {
      const at = this.bit >> 3;
      this.bit += s.bytes * 8;
      return s.bytes === 4 ? this.view.getFloat32(at, true) : this.view.getFloat64(at, true);
    }
    // The default E57 minimum is -2^63. Undo that bias exactly before converting
    // to a double or points a millimetre apart can collapse to the same coordinate.
    if (s.bits === 64) {
      const raw = this.view.getBigUint64(this.bit >> 3, true);
      this.bit += 64;
      return Number(s.min + raw) * s.scale + s.offset;
    }
    let wideRaw = 0n;
    let raw = 0;
    let got = 0;
    let p = this.bit;
    while (got < s.bits) {
      const off = p & 7;
      const take = Math.min(8 - off, s.bits - got);
      const chunk = ((this.buf[p >> 3] ?? 0) >> off) & ((1 << take) - 1);
      if (this.wide) wideRaw |= BigInt(chunk) << BigInt(got);
      else raw += chunk * 2 ** got;
      got += take;
      p += take;
    }
    this.bit = p;
    const value = this.wide ? Number(s.min + wideRaw) : this.minNumber + raw;
    return value * s.scale + s.offset;
  }
}

// --- The reader.

/** Reads an E57 file's scans, handing each valid point to `onPoint`. Throws `E57FormatError` with the reason. */
export function readE57(bytes: Uint8Array, onPoint: E57PointSink, options: { readonly maxRecords: number }): E57Read {
  if (bytes.byteLength < PAGE || String.fromCharCode(...bytes.subarray(0, 8)) !== "ASTM-E57") throw new E57FormatError("is not an E57 file.");
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u64 = (at: number, what: string) => {
    const n = v.getBigUint64(at, true);
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) throw new E57FormatError(`its ${what} is out of range.`);
    return Number(n);
  };
  const major = v.getUint32(8, true);
  const minor = v.getUint32(12, true);
  if (major !== 1) throw new E57FormatError(`is E57 version ${major}.${minor}; only version 1.x is read.`);
  if (u64(40, "page size") !== PAGE) throw new E57FormatError("uses a page size other than 1024 bytes, which is not read.");
  if (u64(16, "file length") !== bytes.byteLength || bytes.byteLength % PAGE) throw new E57FormatError("is cut short or padded: its length doesn't match its header.");
  const pages = bytes.byteLength / PAGE;
  const logicalEnd = pages * PAYLOAD;
  const checked = new Uint8Array(pages);
  const checkPage = (p: number) => {
    if (checked[p]) return;
    if (crc32c(bytes, p * PAGE, p * PAGE + PAYLOAD) !== v.getUint32(p * PAGE + PAYLOAD, false)) {
      throw new E57FormatError(`fails its checksum on page ${p + 1}: the file is damaged.`);
    }
    checked[p] = 1;
  };
  const logicalOf = (physical: number, what: string) => {
    if (!Number.isSafeInteger(physical) || physical < 0 || physical >= bytes.byteLength || physical % PAGE >= PAYLOAD) {
      throw new E57FormatError(`points its ${what} outside the file.`);
    }
    return Math.floor(physical / PAGE) * PAYLOAD + (physical % PAGE);
  };
  const read = (logical: number, length: number, what: string): Uint8Array => {
    if (length < 0 || logical + length > logicalEnd) throw new E57FormatError(`ends inside its ${what}.`);
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const page = Math.floor((logical + done) / PAYLOAD);
      const off = (logical + done) % PAYLOAD;
      const n = Math.min(PAYLOAD - off, length - done);
      checkPage(page);
      out.set(bytes.subarray(page * PAGE + off, page * PAGE + off + n), done);
      done += n;
    }
    return out;
  };
  checkPage(0);

  const xmlLength = u64(32, "XML length");
  if (xmlLength > 64 * 1024 * 1024) throw new E57FormatError("has an XML section over 64 MB.");
  let xml: string;
  try {
    xml = new TextDecoder("utf-8", { fatal: true }).decode(read(logicalOf(u64(24, "XML section"), "XML section"), xmlLength, "XML section"));
  } catch (err) {
    if (err instanceof E57FormatError) throw err;
    throw new E57FormatError("has an XML section that is not UTF-8.");
  }
  const root = parseXml(xml);
  if (root.name !== "e57Root" || typeOf(root) !== "Structure") throw new E57FormatError("has no e57Root in its XML section.");
  const metadata = child(root, "coordinateMetadata")?.text.trim();
  const data3D = child(root, "data3D");
  const scanNodes = data3D && typeOf(data3D) === "Vector" ? data3D.children : [];
  if (!scanNodes.length) throw new E57FormatError("holds no 3D scans (data3D is empty).");
  if (scanNodes.length > 4096) throw new E57FormatError("holds more than 4096 scans.");

  // Counts first, so an over-limit file is refused before any decoding.
  const counts = scanNodes.map((scan, s) => {
    const pts = child(scan, "points");
    if (!pts || typeOf(pts) !== "CompressedVector") throw new E57FormatError(`scan ${s + 1} has no point records.`);
    return countAttr(pts, "recordCount", `Scan ${s + 1}'s points`);
  });
  const records = counts.reduce((a, b) => a + b, 0);
  if (records > options.maxRecords) throw new E57FormatError(`holds ${records.toLocaleString("en-US")} points; link a file with at most ${options.maxRecords.toLocaleString("en-US")}.`);

  const scans: E57ScanRead[] = scanNodes.map((scan, s) => {
    const what = `Scan ${s + 1}`;
    const pts = child(scan, "points") as XmlNode;
    const recordCount = counts[s] ?? 0;
    const prototype = child(pts, "prototype");
    if (!prototype || typeOf(prototype) !== "Structure") throw new E57FormatError(`${what} has no record prototype.`);
    const leaves: { readonly path: string; readonly node: XmlNode }[] = [];
    const flatten = (node: XmlNode, prefix: string) => {
      for (const c of node.children) {
        const t = typeOf(c);
        if (t === "Structure") flatten(c, `${prefix}${c.name}/`);
        else if (t === "Vector" || t === "CompressedVector") throw new E57FormatError(`${what} nests a vector in its point prototype, which is not read.`);
        else leaves.push({ path: `${prefix}${c.name}`, node: c });
      }
    };
    flatten(prototype, "");
    for (const codec of child(pts, "codecs")?.children ?? []) {
      const kind = codec.children.find((c) => c.name !== "inputs")?.name ?? "an unnamed codec";
      if (kind !== "bitPackCodec") throw new E57FormatError(`${what} uses the ${kind} codec; only bit packing is read.`);
    }
    const index = (name: string) => leaves.findIndex((l) => l.path === name);
    const axes = ["cartesianX", "cartesianY", "cartesianZ"].map(index);
    if (axes.some((a) => a < 0)) {
      if (index("sphericalRange") >= 0) throw new E57FormatError(`${what} holds spherical coordinates only (range, azimuth, elevation), which are not read yet. Export it with cartesian coordinates.`);
      throw new E57FormatError(`${what} has no cartesian x, y and z fields.`);
    }
    const specs = leaves.map((l) => fieldSpec(l.node, `${what}'s ${l.path}`));
    const numeric = (i: number, role: string) => {
      const spec = specs[i];
      if (!spec || spec.kind === "other") throw new E57FormatError(`${what}'s ${role} is ${spec?.kind === "other" ? spec.type : "missing"}, not a number.`);
      return spec;
    };
    const colorAt = ["colorRed", "colorGreen", "colorBlue"].map(index);
    const invalidAt = index("cartesianInvalidState");
    const colorInvalidAt = index("isColorInvalid");
    let hasColor = colorAt.every((i) => i >= 0);
    // Colour scaling: the scan's colorLimits, or each field's own range.
    const limits = child(scan, "colorLimits");
    const colorRange = ["Red", "Green", "Blue"].map((c, k) => {
      if (!hasColor) return [0, 1] as const;
      const spec = numeric(colorAt[k] ?? -1, `color${c}`);
      const lo = limits ? elementNumber(child(limits, `color${c}Minimum`), NaN, `${what}'s color${c}Minimum`) : spec.kind === "int" ? Number(spec.min) * spec.scale + spec.offset : (spec.min ?? NaN);
      const hi = limits ? elementNumber(child(limits, `color${c}Maximum`), NaN, `${what}'s color${c}Maximum`) : spec.kind === "int" ? Number(spec.max) * spec.scale + spec.offset : (spec.max ?? NaN);
      return [lo, hi] as const;
    });
    if (hasColor && colorRange.some(([lo, hi]) => !Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo)) hasColor = false;

    // Pose: p_file = R(q) * p_scan + t.
    const poseNode = child(scan, "pose");
    const rot = child(poseNode, "rotation");
    const tr = child(poseNode, "translation");
    const q = ["w", "x", "y", "z"].map((k) => elementNumber(child(rot, k), k === "w" ? 1 : 0, `${what}'s pose rotation ${k}`)) as [number, number, number, number];
    const t = ["x", "y", "z"].map((k) => elementNumber(child(tr, k), 0, `${what}'s pose translation ${k}`)) as [number, number, number];
    const norm = Math.hypot(...q);
    if (!(Math.abs(norm - 1) <= 0.01)) throw new E57FormatError(`${what}'s pose rotation is not a unit quaternion.`);
    const [w, x, y, z] = q.map((c) => c / norm) as [number, number, number, number];
    const r = [
      1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
      2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
      2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y),
    ] as const;

    const streams = new Map<number, FieldStream>();
    const need = (i: number, role: string) => { if (i >= 0 && !streams.has(i)) streams.set(i, new FieldStream(numeric(i, role))); return i >= 0 ? streams.get(i) : undefined; };
    const [sx, sy, sz] = axes.map((i, k) => need(i, ["cartesianX", "cartesianY", "cartesianZ"][k] ?? "")) as [FieldStream, FieldStream, FieldStream];
    const sInvalid = need(invalidAt, "cartesianInvalidState");
    const sColor = hasColor ? colorAt.map((i, k) => need(i, `color${["Red", "Green", "Blue"][k]}`) as FieldStream) : [];
    const sColorInvalid = hasColor ? need(colorInvalidAt, "isColorInvalid") : undefined;
    const all = [...streams.values()];
    let decoded = 0;
    let valid = 0;
    const toByte = (value: number, k: number) => {
      const [lo, hi] = colorRange[k] ?? [0, 1];
      return Math.max(0, Math.min(255, Math.round(((value - lo) / (hi - lo)) * 255)));
    };
    const decodeAvailable = () => {
      const n = Math.min(recordCount - decoded, ...all.map((f) => f.available()));
      for (let i = 0; i < n; i++) {
        const px = sx.next(), py = sy.next(), pz = sz.next();
        const state = sInvalid ? sInvalid.next() : 0;
        let rgb = -1;
        if (hasColor) {
          const cr = sColor[0]?.next() ?? 0, cg = sColor[1]?.next() ?? 0, cb = sColor[2]?.next() ?? 0;
          rgb = sColorInvalid && sColorInvalid.next() !== 0 ? 0x808080 : (toByte(cr, 0) << 16) | (toByte(cg, 1) << 8) | toByte(cb, 2);
        }
        if (state !== 0) continue;
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) throw new E57FormatError(`${what} has a point that is not a finite number.`);
        valid++;
        onPoint(r[0] * px + r[1] * py + r[2] * pz + t[0], r[3] * px + r[4] * py + r[5] * pz + t[1], r[6] * px + r[7] * py + r[8] * pz + t[2], rgb);
      }
      decoded += n;
    };

    if (recordCount > 0) {
      const sectionAt = logicalOf(countAttr(pts, "fileOffset", `${what}'s points`), `${what}'s binary section`);
      const head = read(sectionAt, 32, `${what}'s binary section`);
      const hv = new DataView(head.buffer);
      if (hv.getUint8(0) !== 1) throw new E57FormatError(`${what}'s binary section is not a compressed vector section.`);
      const sectionLength = Number(hv.getBigUint64(8, true));
      const sectionEnd = sectionAt + sectionLength;
      if (!Number.isSafeInteger(sectionEnd) || sectionLength < 32 || sectionEnd > logicalEnd) throw new E57FormatError(`${what}'s binary section runs past the file.`);
      let at = logicalOf(Number(hv.getBigUint64(16, true)), `${what}'s first data packet`);
      if (at < sectionAt + 32) throw new E57FormatError(`${what}'s first data packet lies before its section.`);
      while (decoded < recordCount) {
        if (at + 4 > sectionEnd) throw new E57FormatError(`${what} ends before its last point.`);
        const ph = new DataView(read(at, 4, `${what}'s packets`).buffer);
        const type = ph.getUint8(0);
        const length = ph.getUint16(2, true) + 1;
        if (at + length > sectionEnd) throw new E57FormatError(`${what} has a packet that runs past its section.`);
        if (type === 1) {
          const packet = read(at, length, `${what}'s packets`);
          const pv = new DataView(packet.buffer);
          const count = length >= 6 ? pv.getUint16(4, true) : -1;
          if (count !== leaves.length || 6 + 2 * count > length) throw new E57FormatError(`${what} has a data packet whose streams don't match its prototype.`);
          let from = 6 + 2 * count;
          for (let k = 0; k < count; k++) {
            const n = pv.getUint16(6 + 2 * k, true);
            if (from + n > length) throw new E57FormatError(`${what} has a data packet whose streams run past it.`);
            streams.get(k)?.push(packet.subarray(from, from + n));
            from += n;
          }
          decodeAvailable();
        } else if (type !== 0 && type !== 2) {
          throw new E57FormatError(`${what} has a packet of unknown type ${type}.`);
        }
        at += length;
      }
    }
    const name = child(scan, "name")?.text.trim();
    const xSpec = specs[axes[0] ?? 0];
    return {
      name: name ? name.slice(0, 200) : null, records: recordCount, points: valid,
      coordinates: xSpec?.kind === "float" ? "float" : xSpec?.kind === "int" && xSpec.scaled ? "scaled_integer" : "integer",
      color: hasColor, intensity: index("intensity") >= 0,
      pose: poseNode ? { rotation: q, translationM: t } : null,
    };
  });
  return { version: `${major}.${minor}`, coordinateMetadata: metadata ? metadata.slice(0, 400) : null, scans, records };
}
