// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { sha256HexOf } from "../authorship/canonical";
import { canonicalJson } from "../canonical";
import type { SitePoint } from "../site";

export const MAX_PCF_BYTES = 4 * 1024 * 1024;
const MAX_LINES = 60_000;
const MAX_LOCATIONS = 300;
const MAX_COORDINATE_MM = 1e10;
const MAX_RUNS = 2_000;
const stamp = (value: string | Uint8Array) => `sha256:${sha256HexOf(value)}`;
const label = (n: number) => z.string().trim().min(1).max(n).refine((value) => !/\p{Cc}/u.test(value));
const sourceSchema = z.object({ key: label(160), revision: label(80) }).strict();
const coordinates = { MM: 1, INCH: 25.4, "MM-HUNDREDTHS": 0.01 } as const;
const bore = { MM: 1, INCH: 25.4, "INCH-SIXTEENTH": 25.4 / 16 } as const;
type CoordUnit = keyof typeof coordinates;
type BoreUnit = keyof typeof bore;

interface EndPoint {
  readonly source: SitePoint;
  readonly pointMm: SitePoint;
  readonly nominalBore: number;
  readonly nominalBoreMm: number;
}

function endpoint(parts: readonly string[], coord: CoordUnit, size: BoreUnit): EndPoint | null {
  const raw = parts.slice(0, 4);
  if (raw.length < 4 || raw.some((value) => !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(value))) return null;
  if ((coord === "MM-HUNDREDTHS" && raw.slice(0, 3).some((value) => !/^[+-]?\d+$/u.test(value)))
    || (size === "INCH-SIXTEENTH" && !/^\+?\d+$/u.test(raw[3]!))) return null;
  const [x, y, z, nominalBore] = raw.map(Number) as [number, number, number, number];
  const pointMm = { x: x * coordinates[coord], y: y * coordinates[coord], z: z * coordinates[coord] };
  const nominalBoreMm = nominalBore * bore[size];
  if (!Object.values(pointMm).every((n) => Number.isFinite(n) && Math.abs(n) <= MAX_COORDINATE_MM)
    || !Number.isFinite(nominalBoreMm) || nominalBoreMm <= 0 || nominalBoreMm > 100_000) return null;
  return { source: { x, y, z }, pointMm, nominalBore, nominalBoreMm };
}

type Unread = { readonly kind: string; readonly pipeline: string; readonly line: number; readonly reason: "unsupported-component" | "invalid-endpoints" };
type Run = { readonly pipeline: string; readonly line: number; readonly ends: readonly [EndPoint, EndPoint] };

/** Read the supported evidence from one exact text PCF. It does not open ISOGEN paths or construct a model. */
export function preparePcfReference(original: Uint8Array, source: unknown) {
  const metadata = sourceSchema.parse(source);
  if (original.length === 0 || original.length > MAX_PCF_BYTES) throw new Error("Choose a non-empty local text PCF no larger than 4 MiB.");
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(original); }
  catch { throw new Error("Use a supported ASCII or UTF-8 text PCF."); }
  if (/\p{Cc}/u.test(text.replace(/[\r\n\t]/gu, "")) || /\r(?!\n)/u.test(text)) throw new Error("The PCF contains an unsupported control character.");
  const lines = text.split(/\r?\n/u);
  if (lines.length > MAX_LINES || lines.some((line) => line.length > 4096) || !/^ISOGEN-FILES[ \t]+\S/u.test(lines[0] ?? "")) {
    throw new Error("The PCF exceeds its text limits or does not begin with a recognizable ISOGEN header.");
  }
  let coord: CoordUnit | undefined, size: BoreUnit | undefined, pipeline: string | undefined, readingMaterials = false;
  const pipelines = new Set<string>();
  const runs: Run[] = [], unread: Unread[] = [];
  let omitted = 0, opaqueRecords = 0;
  let current: { readonly kind: string; readonly line: number; readonly ends: (EndPoint | null)[] } | undefined;
  const skip = (entry: Unread) => { if (unread.length < MAX_LOCATIONS) unread.push(entry); else omitted++; };
  const flush = () => {
    if (!current || !pipeline) return;
    const [a, b] = current.ends;
    if (current.kind !== "PIPE") skip({ kind: current.kind, pipeline, line: current.line, reason: "unsupported-component" });
    else if (!a || !b || current.ends.length !== 2 || a.nominalBoreMm !== b.nominalBoreMm
      || (a.pointMm.x === b.pointMm.x && a.pointMm.y === b.pointMm.y && a.pointMm.z === b.pointMm.z)) {
      skip({ kind: current.kind, pipeline, line: current.line, reason: "invalid-endpoints" });
    } else {
      if (runs.length >= MAX_RUNS) throw new Error("The PCF exceeds the supported 2,000 straight records. Review a smaller file.");
      runs.push({ pipeline, line: current.line, ends: [a, b] });
    }
    current = undefined;
  };
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i]!;
    if (!row.trim()) continue;
    const indented = /^[ \t]/u.test(row), [keyword, ...fields] = row.trim().split(/[ \t]+/u);
    if (!keyword) continue;
    if (readingMaterials) { opaqueRecords++; continue; }
    if (indented) {
      if (keyword === "END-POINT" && current?.kind === "PIPE" && coord && size) current.ends.push(endpoint(fields, coord, size));
      else opaqueRecords++;
      continue;
    }
    flush();
    if (keyword === "UNITS-CO-ORDS" || keyword === "UNITS-BORE") {
      const code = fields[0] ?? "";
      if (fields.length !== 1 || pipeline) throw new Error("Both PCF units must be declared once before the first pipeline.");
      if (keyword === "UNITS-CO-ORDS") {
        if (coord || !Object.hasOwn(coordinates, code)) throw new Error("PCF coordinate units are repeated or unsupported.");
        coord = code as CoordUnit;
      } else {
        if (size || !Object.hasOwn(bore, code)) throw new Error("PCF nominal bore units are repeated or unsupported.");
        size = code as BoreUnit;
      }
    } else if (keyword === "PIPELINE-REFERENCE") {
      if (!coord || !size) throw new Error("PCF coordinate and nominal bore units are required before the pipeline.");
      const result = label(160).safeParse(row.slice(keyword.length).trim());
      if (!result.success) throw new Error("A PCF pipeline reference is empty or above its length limit.");
      pipeline = result.data;
      pipelines.add(pipeline);
      if (pipelines.size > 200) throw new Error("The PCF exceeds its 200 pipeline reference limit.");
    } else if (keyword === "MATERIALS") {
      readingMaterials = true;
      opaqueRecords++;
    } else if (pipeline && fields.length === 0 && /^[A-Z][A-Z0-9-]{0,60}$/u.test(keyword)) current = { kind: keyword, line: i + 1, ends: [] };
    else opaqueRecords++;
  }
  flush();
  if (!coord || !size || pipelines.size === 0) throw new Error("PCF needs separate coordinate and nominal-bore units and at least one declared pipeline.");
  const sourceDigest = stamp(original);
  const sourcePin = { ...metadata, sourceDigest, byteLength: original.length };
  const segments = runs.map((run) => ({ ...run, id: `pcf:${stamp(canonicalJson([sourcePin, run.line])).slice(7)}` }));
  const body = {
    schema: "mutiny-pcf-reference/v1" as const, source: sourcePin, units: { coordinates: coord, nominalBore: size },
    frame: "unregistered-source" as const, pipelines: [...pipelines], segments,
    coverage: { supported: segments.length, unsupported: unread.length + omitted, unread, omitted, opaqueRecords, warnings: [
      "Only supported straight centreline coordinates were read. No fitting geometry, connections, material, outside diameter or engineering properties are inferred.",
      "This reference remains in source coordinates. It does not establish registration to a model or site, or certify clearance.",
    ] },
  };
  return { ...body, id: stamp(canonicalJson(body)) };
}

/** OBJ linework is in source axis order and in mm. It is not a mesh or saved model edit. */
export function pcfReferenceObj(receipt: ReturnType<typeof preparePcfReference>): string {
  const header = ["# MutinyBIM local PCF reference, coordinates in mm, source axes not registered", `# Source ${receipt.source.sourceDigest}`, `# Evidence ${receipt.id}`];
  const rows = receipt.segments.flatMap((segment, i) => [
    `# PCF line ${segment.line}`, ...segment.ends.map(({ pointMm: { x, y, z } }) => `v ${x} ${y} ${z}`), `l ${2 * i + 1} ${2 * i + 2}`,
  ]);
  return [...header, ...rows, ""].join("\n");
}
