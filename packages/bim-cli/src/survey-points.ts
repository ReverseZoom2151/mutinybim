// SPDX-License-Identifier: Apache-2.0
import { maxBytes, maxPoints, MiB, pointCloudCursor, view, type Vec } from "./point-cloud-stream";

type Summary = { readonly pointCount: number; readonly extent: { readonly min: Vec; readonly max: Vec } };
const frame = { status: "unresolved", units: "as_recorded_not_inferred" } as const;
const numberText = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;
function coordinate(raw: string): number {
  const text = raw.trim();
  const value = Number(text);
  if (!numberText.test(text) || !Number.isFinite(value)) throw new Error("A survey row has a nonnumeric or nonfinite value.");
  return value;
}

function measured() {
  const min: Vec = [Infinity, Infinity, Infinity], max: Vec = [-Infinity, -Infinity, -Infinity];
  let pointCount = 0;
  const append = (x: number, y: number, z: number) => {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error("A survey point has a nonfinite coordinate.");
    if (++pointCount > maxPoints) throw new Error("Choose a survey source with at most 10,000,000 points.");
    if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
    if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
    if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
  };
  const summary = (): Summary => {
    if (!pointCount) throw new Error("No survey points were present.");
    return { pointCount, extent: { min, max } };
  };
  return { append, summary };
}

/** One physical line, commas, conventional doubled-quote escaping. No guess at separator or multiline records. */
function csvFields(line: string): string[] {
  const fields: string[] = [];
  let at = 0;
  for (;;) {
    if (fields.length >= 64) throw new Error("A point row exceeds 64 columns.");
    if (line[at] === '"') {
      at++;
      let field = "", closed = false;
      while (at < line.length) {
        const c = line[at++]!;
        if (c !== '"') field += c;
        else if (line[at] === '"') { field += '"'; at++; }
        else { closed = true; break; }
      }
      if (!closed || (at < line.length && line[at] !== ",")) throw new Error("The CSV needs single-line, well-formed quoted fields.");
      fields.push(field);
    } else {
      let end = line.indexOf(",", at);
      if (end === -1) end = line.length;
      const field = line.slice(at, end);
      if (field.includes('"')) throw new Error("The CSV has an unexpected quote.");
      fields.push(field);
      at = end;
    }
    if (at === line.length) return fields;
    at++;
  }
}

export async function inspectDelimitedSurvey(chunks: AsyncIterable<Uint8Array>, format: "csv" | "xyz", columns: readonly [number, number, number], header: boolean) {
  if (new Set(columns).size !== 3 || columns.length !== 3 || columns.some((c) => !Number.isInteger(c) || c < 1 || c > 64)) {
    throw new Error("Name three distinct 1-based x,y,z columns between 1 and 64.");
  }
  const input = chunks[Symbol.asyncIterator]();
  const c = pointCloudCursor(input), measure = measured();
  const [colX, colY, colZ] = columns, needed = Math.max(colX, colY, colZ);
  let first = true, width: number | undefined, row = 0;
  let firstSample: Vec | undefined;
  const lastSample: Vec = [0, 0, 0];
  try {
    for (let raw = await c.line(); raw !== null; raw = await c.line()) {
      if (first) raw = raw.replace(/^\uFEFF/u, "");
      first = false;
      if (!raw.trim()) continue;
      if (raw.includes("\0")) throw new Error("The survey table has non-text data.");
      const fields = format === "csv" ? csvFields(raw) : raw.trim().split(/[ \t]+/u);
      if (fields.length > 64 || needed > fields.length || (width !== undefined && width !== fields.length)) {
        throw new Error("The survey table has inconsistent columns or cannot supply its declared x,y,z columns.");
      }
      width = fields.length;
      if (row++ === 0 && header) continue;
      const x = coordinate(fields[colX - 1]!), y = coordinate(fields[colY - 1]!), z = coordinate(fields[colZ - 1]!);
      measure.append(x, y, z);
      firstSample ??= [x, y, z];
      lastSample[0] = x; lastSample[1] = y; lastSample[2] = z;
    }
    const shape = measure.summary();
    const samples = [{ point: 1, xyz: firstSample! }, ...(shape.pointCount > 1 ? [{ point: shape.pointCount, xyz: lastSample }] : [])];
    return { schema: "mutiny-delimited-survey-inspection-v1" as const, source: await c.finish(), format, columns, header,
      coordinateFrame: frame, ...shape, samples, importsGeometry: false as const };
  } finally { await input.return?.(); }
}

type Scalar = "char" | "uchar" | "short" | "ushort" | "int" | "uint" | "float" | "double";
const scalarBytes: Record<Scalar, number> = { char: 1, uchar: 1, short: 2, ushort: 2, int: 4, uint: 4, float: 4, double: 8 };
const scalarOf = (name: string): Scalar | undefined => Object.hasOwn(scalarBytes, name) ? name as Scalar : undefined;
function scalarBinary(v: DataView, at: number, kind: Scalar, le: boolean): number {
  switch (kind) {
    case "char": return v.getInt8(at);
    case "uchar": return v.getUint8(at);
    case "short": return v.getInt16(at, le);
    case "ushort": return v.getUint16(at, le);
    case "int": return v.getInt32(at, le);
    case "uint": return v.getUint32(at, le);
    case "float": return v.getFloat32(at, le);
    case "double": return v.getFloat64(at, le);
  }
}
function scalarAscii(raw: string, kind: Scalar): number {
  const value = coordinate(raw);
  if (kind === "double") return value;
  if (kind === "float") {
    const narrowed = Math.fround(value);
    if (!Number.isFinite(narrowed)) throw new Error("A PLY float exceeds its declared type.");
    return narrowed;
  }
  const signed = !kind.startsWith("u"), bits = 8 * scalarBytes[kind] - (signed ? 1 : 0), limit = 2 ** bits;
  if (!/^[+-]?\d+$/u.test(raw) || !Number.isInteger(value) || value < (signed ? -limit : 0) || value >= limit) {
    throw new Error("A PLY integer exceeds its declared type.");
  }
  return value;
}

/** PLY 1.0 vertices only. No mesh triangulation, list vertex properties or guessed frames. */
export async function inspectSurveyPly(chunks: AsyncIterable<Uint8Array>) {
  const input = chunks[Symbol.asyncIterator](), c = pointCloudCursor(input), measure = measured();
  try {
    if (await c.line() !== "ply") throw new Error("This is not a PLY source.");
    const format = /^format (ascii|binary_little_endian|binary_big_endian) 1\.0$/u.exec(await c.line() ?? "")?.[1];
    if (!format) throw new Error("Only ASCII and binary PLY version 1.0 vertex tables are supported.");
    const properties: { name: string; kind: Scalar; offset: number }[] = [];
    const elements = new Set<string>();
    let active: string | undefined, count: number | undefined, stride = 0;
    for (;;) {
      const row = await c.line();
      if (row === null || c.position() > 16_384) throw new Error("The PLY header is missing an end or exceeds 16 KiB.");
      const words = row.trim().split(/[ \t]+/u);
      if (words[0] === "end_header" && words.length === 1) break;
      if (words[0] === "comment" || words[0] === "obj_info") continue;
      if (words[0] === "element" && words.length === 3 && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(words[1]!) && /^\d{1,8}$/u.test(words[2]!)) {
        active = words[1]!;
        if (elements.has(active)) throw new Error("A PLY element declaration is repeated.");
        elements.add(active);
        const n = Number(words[2]);
        if (active !== "vertex" && n !== 0) throw new Error("PLY meshes or other nonempty element types are not read as surveys. Export just the vertices.");
        if (active === "vertex") count = n;
      } else if (words[0] === "property" && active) {
        if (words[1] === "list" && active !== "vertex" && words.length === 5 && scalarOf(words[2]!) && scalarOf(words[3]!)
          && /^[A-Za-z_][A-Za-z0-9_]*$/u.test(words[4]!)) continue; // An explicitly empty, unsupported element.
        const kind = scalarOf(words[1] ?? ""), name = words[2] ?? "";
        if (!kind || words.length !== 3 || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) throw new Error("PLY vertex rows need declared scalar properties.");
        if (active !== "vertex") continue;
        if (properties.length >= 64 || properties.some((p) => p.name === name)) throw new Error("PLY vertex properties are repeated or exceed 64 columns.");
        properties.push({ name, kind, offset: stride });
        stride += scalarBytes[kind];
      } else throw new Error("The PLY header has an invalid element or property.");
    }
    const axes = ["x", "y", "z"].map((axis) => properties.findIndex(({ name }) => name === axis)) as Vec;
    if (!count || count > maxPoints || axes.some((i) => i < 0)) throw new Error("PLY needs 1 to 10,000,000 explicitly named x,y,z vertices.");
    const at = new Set([0, Math.floor(count / 2), count - 1]);
    const samples: { point: number; xyz: Vec }[] = [];
    const record = (index: number, x: number, y: number, z: number) => {
      measure.append(x, y, z);
      if (at.has(index)) samples.push({ point: index + 1, xyz: [x, y, z] });
    };
    if (format === "ascii") {
      for (let i = 0; i < count; i++) {
        const raw = await c.line();
        const words = raw?.trim().split(/[ \t]+/u);
        if (!words || words.length !== properties.length) throw new Error("The PLY ASCII vertex table does not match its declarations.");
        const values = properties.map(({ kind }, j) => scalarAscii(words[j]!, kind));
        record(i, values[axes[0]]!, values[axes[1]]!, values[axes[2]]!);
      }
      for (let raw = await c.line(); raw !== null; raw = await c.line()) if (raw.trim()) throw new Error("The PLY has extra ASCII rows after the vertex table.");
    } else {
      if (count * stride + c.position() > maxBytes) throw new Error("The PLY vertex table exceeds the byte limit.");
      const le = format === "binary_little_endian", batch = Math.floor(MiB / stride);
      const xyz = axes.map((i) => properties[i]!);
      for (let i = 0; i < count;) {
        const n = Math.min(batch, count - i);
        const v = view(await c.take(n * stride));
        for (let j = 0, pos = 0; j < n; j++, pos += stride, i++) {
          record(i, scalarBinary(v, pos + xyz[0]!.offset, xyz[0]!.kind, le), scalarBinary(v, pos + xyz[1]!.offset, xyz[1]!.kind, le),
            scalarBinary(v, pos + xyz[2]!.offset, xyz[2]!.kind, le));
        }
      }
      if (await c.hasRemaining()) throw new Error("The PLY has extra bytes after the binary vertex table.");
    }
    return { schema: "mutiny-ply-inspection-v1" as const, source: await c.finish(), format, coordinateFrame: frame,
      vertexProperties: properties.map(({ name, kind }) => ({ name, kind })), ...measure.summary(), samples, importsGeometry: false as const };
  } finally { await input.return?.(); }
}
