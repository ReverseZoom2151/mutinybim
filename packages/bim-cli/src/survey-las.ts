// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import type { MutinyIo } from "./cli";

const MiB = 1024 * 1024;
const maxBytes = 250_000_000;
const maxPoints = 10_000_000;
const minRecord = [20, 28, 26, 34, 57, 63, 30, 36, 38, 59, 67];
type Vec = [number, number, number];
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const digest = (data: Uint8Array) => `sha512:${createHash("sha512").update(data).digest("hex")}`;

/** Hash each original chunk exactly once. Only one fixed-size request is retained across chunk boundaries. */
function cursor(input: AsyncIterator<Uint8Array>) {
  const hash = createHash("sha512");
  let chunk: Uint8Array = new Uint8Array(), index = 0, consumed = 0, loaded = 0, done = false;
  async function next() {
    const result = await input.next();
    if (result.done) { done = true; return; }
    chunk = result.value;
    index = 0;
    if (!chunk.byteLength || chunk.byteLength > MiB) throw new Error("Read the survey source in nonempty chunks of at most 1 MiB.");
    loaded += chunk.byteLength;
    if (loaded > maxBytes) throw new Error("The LAS source exceeds this inspection's 250 MB byte limit.");
    hash.update(chunk);
  }
  async function take(size: number) {
    if (!Number.isSafeInteger(size) || size < 0 || size > MiB) throw new Error("A LAS read is out of bounds.");
    if (size === 0) return new Uint8Array();
    if (index >= chunk.byteLength && !done) await next();
    if (!done && index + size <= chunk.byteLength) {
      const read = chunk.subarray(index, index + size);
      index += size;
      consumed += size;
      return read;
    }
    const data = new Uint8Array(size);
    for (let at = 0; at < size;) {
      if (index >= chunk.byteLength && !done) await next();
      if (done) throw new Error("The LAS source ends before its declared header, records or points.");
      const count = Math.min(size - at, chunk.byteLength - index);
      data.set(chunk.subarray(index, index + count), at);
      index += count;
      at += count;
      consumed += count;
    }
    return data;
  }
  async function skip(count: number) {
    if (!Number.isSafeInteger(count) || count < 0 || consumed + count > maxBytes) throw new Error("A declared LAS offset is out of bounds.");
    while (count > 0) {
      const size = Math.min(count, MiB);
      await take(size);
      count -= size;
    }
  }
  return { take, skip, position: () => consumed, async finish() {
    while (!done) await next();
    return { byteLength: loaded, digest: `sha512:${hash.digest("hex")}` };
  } };
}

/**
 * Inspect bounded uncompressed LAS 1.2–1.4 point coordinates with exact source provenance.
 * The marks, classifications, waveform and extra attributes never become BIM records.
 */
export async function inspectSurveyLas(chunks: AsyncIterable<Uint8Array>) {
  const input = chunks[Symbol.asyncIterator]();
  const c = cursor(input);
  try {
    const first = await c.take(227);
    if (new TextDecoder().decode(first.subarray(0, 4)) !== "LASF") throw new Error("This is not a LAS source.");
    const h = view(first);
    const minor = h.getUint8(25), size = h.getUint16(94, true), dataAt = h.getUint32(96, true), vlrs = h.getUint32(100, true);
    const minHeader = minor === 2 ? 227 : minor === 3 ? 235 : minor === 4 ? 375 : 0;
    if (h.getUint8(24) !== 1 || !minHeader) throw new Error("Only uncompressed LAS versions 1.2 through 1.4 are supported.");
    if (size < minHeader || size > 4096 || dataAt < size || dataAt > maxBytes || vlrs > 1024
      || vlrs * 54 > dataAt - size) throw new Error("The LAS header, point offset or VLR count is out of bounds.");
    const rawFormat = h.getUint8(104);
    const wktFlag = (h.getUint16(6, true) & 16) !== 0;
    if (rawFormat & 0x80) throw new Error("Compressed LAZ is not read. Export an uncompressed LAS copy and keep both source revisions.");
    const length = h.getUint16(105, true), legacy = h.getUint32(107, true);
    const minimum = minRecord[rawFormat];
    if (!minimum || rawFormat > (minor === 2 ? 3 : minor === 3 ? 5 : 10) || length < minimum || length > 4096) {
      throw new Error("The LAS point format or record length is not supported.");
    }
    if (rawFormat >= 6 && !wktFlag) throw new Error("LAS 1.4 point formats 6–10 must set the WKT flag.");
    const extended = view(await c.take(size - 227));
    const extraAt = minor === 4 ? extended.getBigUint64(8, true) : 0n;
    const evlrs = minor === 4 ? extended.getUint32(16, true) : 0;
    const extCount = minor === 4 ? extended.getBigUint64(20, true) : 0n;
    if (minor === 4 && ((rawFormat >= 6 && legacy !== 0) || (extCount !== 0n && legacy !== 0 && extCount !== BigInt(legacy)))) {
      throw new Error("The legacy and current LAS point counts conflict.");
    }
    const count = extCount || BigInt(legacy);
    if (count < 1n || count > BigInt(maxPoints) || BigInt(dataAt) + count * BigInt(length) > BigInt(maxBytes)) {
      throw new Error("Use a smaller LAS with 1 to 10,000,000 points within the byte limit.");
    }
    const pointCount = Number(count), dataEnd = dataAt + pointCount * length;
    if (evlrs > 1024 || (evlrs ? extraAt < BigInt(dataEnd) || extraAt > BigInt(maxBytes) : extraAt !== 0n)) throw new Error("The extended LAS metadata is out of bounds.");
    const scale = [131, 139, 147].map((at) => h.getFloat64(at, true)) as Vec;
    const offset = [155, 163, 171].map((at) => h.getFloat64(at, true)) as Vec;
    const headerMax = [179, 195, 211].map((at) => h.getFloat64(at, true)) as Vec;
    const headerMin = [187, 203, 219].map((at) => h.getFloat64(at, true)) as Vec;
    if (scale.some((s) => !Number.isFinite(s) || s <= 0) || [...offset, ...headerMin, ...headerMax].some((v) => !Number.isFinite(v))
      || headerMin.some((min, axis) => min > headerMax[axis]!)) throw new Error("The LAS scale, offsets or header bounds are invalid.");
    const projectionRecords: { kind: "vlr" | "evlr"; recordId: number; byteOffset: number; bytes: number; digest: string }[] = [];
    async function metadata(records: number, kind: "vlr" | "evlr", end: number) {
      const headerBytes = kind === "vlr" ? 54 : 60;
      for (let i = 0; i < records; i++) {
        if (c.position() + headerBytes > end) throw new Error("A LAS metadata header overlaps the point records.");
        const head = await c.take(headerBytes);
        const meta = view(head);
        const user = new TextDecoder().decode(head.subarray(2, 18)).split("\0", 1)[0]!.trimEnd();
        const recordId = meta.getUint16(18, true);
        const bytes = kind === "vlr" ? meta.getUint16(20, true) : Number(meta.getBigUint64(20, true));
        if (!Number.isSafeInteger(bytes) || c.position() + bytes > end) throw new Error("A LAS metadata record crosses its declared boundary.");
        if (user === "laszip encoded") throw new Error("Compressed LAZ is not read. Export an uncompressed LAS copy and keep both source revisions.");
        if (user === "LASF_Projection" && [2111, 2112, 34735, 34736, 34737].includes(recordId)) {
          if (!bytes || bytes > MiB || projectionRecords.length >= 32) throw new Error("The LAS projection metadata exceeds this review's bounds.");
          projectionRecords.push({ kind, recordId, byteOffset: c.position(), bytes, digest: digest(await c.take(bytes)) });
        } else await c.skip(bytes);
      }
    }
    await metadata(vlrs, "vlr", dataAt);
    await c.skip(dataAt - c.position());
    const min: Vec = [Infinity, Infinity, Infinity], max: Vec = [-Infinity, -Infinity, -Infinity];
    const sampleAt = new Set([0, Math.floor(pointCount / 2), pointCount - 1]);
    const samples: { point: number; xyz: Vec }[] = [];
    const batch = Math.floor(MiB / length);
    for (let point = 0; point < pointCount;) {
      const n = Math.min(batch, pointCount - point);
      const v = view(await c.take(n * length));
      for (let i = 0, at = 0; i < n; i++, at += length, point++) {
        const x = v.getInt32(at, true) * scale[0] + offset[0];
        const y = v.getInt32(at + 4, true) * scale[1] + offset[1];
        const z = v.getInt32(at + 8, true) * scale[2] + offset[2];
        if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error("A LAS coordinate is outside the finite numeric range.");
        if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
        if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
        if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
        if (sampleAt.has(point)) samples.push({ point: point + 1, xyz: [x, y, z] });
      }
    }
    if (evlrs) { await c.skip(Number(extraAt) - c.position()); await metadata(evlrs, "evlr", maxBytes); }
    const endRead = c.position();
    const source = await c.finish();
    return { schema: "mutiny-las-inspection-v1" as const, source, version: `1.${minor}`, pointFormat: rawFormat, pointRecordBytes: length, pointCount,
      coordinateFrame: { status: "unresolved" as const, units: "as_recorded_not_inferred" as const, scale, offset,
        wktFlag, projectionRecords },
      extent: { min, max }, headerExtent: { min: headerMin, max: headerMax,
        agrees: min.every((value, axis) => Math.abs(value - headerMin[axis]!) <= Math.max(1e-8, scale[axis]! / 100)
          && Math.abs(max[axis]! - headerMax[axis]!) <= Math.max(1e-8, scale[axis]! / 100)) },
      samples, uninterpretedGapBytes: evlrs ? Number(extraAt) - dataEnd : 0,
      uninterpretedTrailingBytes: source.byteLength - endRead, importsGeometry: false as const,
    };
  } finally { await input.return?.(); }
}

export async function runSurveyLas(args: readonly string[], io: MutinyIo): Promise<number> {
  try {
    const [file, ...flags] = args;
    if (!file || flags.some((flag) => flag !== "--json") || flags.length > 1) throw new Error("Use mutiny survey inspect <file.las> [--json].");
    if (/\.(?:laz|e57)$/iu.test(file)) throw new Error("LAZ and E57 are not read here. Keep the original and provide an uncompressed LAS copy with source conversion provenance.");
    if (!/\.las$/iu.test(file) || !io.streamFile) throw new Error("This command needs a local uncompressed .las file and a streaming file reader.");
    const review = await inspectSurveyLas(io.streamFile(file));
    io.stdout(JSON.stringify(review, null, 2));
    return 0;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
