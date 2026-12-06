// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { compareSurveyConversionControls, readSurveyConversionPlan, type SurveyConversionPlan } from "@permitzip/bim-kernel";
import type { MutinyIo } from "./cli";
import { MiB, pointCloudCursor, view } from "./point-cloud-stream";
import { inspectSurveyLas } from "./survey-las";

type CloudStream = AsyncIterable<Uint8Array>;
const decoder = new TextDecoder("utf-8", { fatal: true });

async function checkOriginal(stream: CloudStream, original: SurveyConversionPlan["original"]) {
  const input = stream[Symbol.asyncIterator](), c = pointCloudCursor(input);
  try {
    let declaredHeaderPoints: number | null = null;
    let e57PhysicalLength: bigint | null = null;
    let lazPointOffset: number | null = null;
    if (original.format === "e57") {
      const bytes = await c.take(48), header = view(bytes);
      if (decoder.decode(bytes.subarray(0, 8)) !== "ASTM-E57" || header.getUint32(8, true) !== 1) throw new Error("The original is not an E57 version 1 file.");
      e57PhysicalLength = header.getBigUint64(16, true);
      const xmlOffset = header.getBigUint64(24, true), xmlLength = header.getBigUint64(32, true);
      if (xmlOffset < 48n || xmlOffset >= e57PhysicalLength || !xmlLength || xmlLength > e57PhysicalLength - xmlOffset
        || !header.getBigUint64(40, true)) throw new Error("The original E57 file header does not describe bounded original data.");
    } else {
      const bytes = await c.take(227), header = view(bytes);
      const minor = header.getUint8(25), size = header.getUint16(94, true), pointOffset = header.getUint32(96, true);
      if (decoder.decode(bytes.subarray(0, 4)) !== "LASF" || header.getUint8(24) !== 1 || minor < 2 || minor > 4 || !(header.getUint8(104) & 0x80)) {
        throw new Error("The original is not a compressed LAZ 1.2–1.4 file.");
      }
      if (size < (minor === 4 ? 375 : minor === 3 ? 235 : 227) || size > 4096 || pointOffset < size) {
        throw new Error("The original LAZ header or point offset is invalid.");
      }
      lazPointOffset = pointOffset;
      const legacy = header.getUint32(107, true);
      const extended = minor === 4 ? view(await c.take(size - 227)).getBigUint64(20, true) : 0n;
      if (extended && legacy && extended !== BigInt(legacy)) throw new Error("The original LAZ point counts conflict.");
      declaredHeaderPoints = Number(extended || BigInt(legacy));
      if (declaredHeaderPoints !== original.declaredPoints) throw new Error("The original LAZ header count does not match the retained conversion basis.");
    }
    const bytes = await c.finish();
    if (e57PhysicalLength !== null && e57PhysicalLength !== BigInt(bytes.byteLength)) throw new Error("The E57 physical length is not the retained file length.");
    if (lazPointOffset !== null && lazPointOffset >= bytes.byteLength) throw new Error("The LAZ has no data at its declared point offset.");
    if (bytes.digest !== original.digest) throw new Error("The original survey bytes do not match the retained SHA-512 digest.");
    return { ...bytes, format: original.format, declaredHeaderPoints, layoutCheck: "header_and_exact_bytes_only" as const };
  } finally { await input.return?.(); }
}

async function smallBasis(chunks: CloudStream): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of chunks) {
    length += chunk.byteLength;
    if (length > MiB) throw new Error("Keep the conversion basis under 1 MiB.");
    parts.push(Uint8Array.from(chunk));
  }
  return Buffer.concat(parts, length);
}

/** Reopen independently prepared conversion files and recalculate only the named controls. */
export async function verifySurveyConversion(originalBytes: CloudStream, convertedBytes: CloudStream, basisBytes: Uint8Array, extension?: "e57" | "laz") {
  if (!basisBytes.byteLength || basisBytes.byteLength > MiB) throw new Error("Supply a bounded conversion basis JSON of at most 1 MiB.");
  const data = readSurveyConversionPlan(JSON.parse(decoder.decode(basisBytes)));
  if (extension && extension !== data.original.format) throw new Error("The original extension and the retained format declaration disagree.");
  const original = await checkOriginal(originalBytes, data.original);
  const converted = await inspectSurveyLas(convertedBytes, data.control.map(({ targetPoint }) => targetPoint));
  if (converted.source.digest !== data.converted.digest) throw new Error("The converted LAS bytes do not match the retained SHA-512 digest.");
  if (converted.pointCount !== data.original.declaredPoints) throw new Error("The converted point count does not match the declared original selection.");
  const controls = compareSurveyConversionControls(data, new Map(converted.samples.map(({ point, xyz }) => [point, xyz])));
  return {
    format: "mutiny-survey-conversion-review-v1" as const, basisDigest: `sha512:${createHash("sha512").update(basisBytes).digest("hex")}`,
    original, converted: { ...converted.source, pointCount: converted.pointCount, headerExtentAgrees: converted.headerExtent.agrees },
    selection: { declaredOriginalPoints: data.original.declaredPoints, ...(data.original.format === "e57"
      ? { kind: "declared_single_scan" as const, scanIndex: data.original.scanIndex, originalPointCountBasis: "independent_source_declaration" as const }
      : { kind: "declared_full_file" as const, originalPointCountBasis: "laz_header" as const }) },
    conversionRef: data.conversionRef, independentSourceReadRef: data.independentSourceReadRef,
    coordinateBasis: { datum: data.datum, source: data.source, targetUnit: data.converted.unit, placement: data.placement,
      standing: "declared_not_geodetically_validated" as const },
    toleranceMm: data.toleranceMm, controls, standing: converted.headerExtent.agrees && controls.every(({ standing }) => standing === "matched")
      ? "declared_controls_match" as const : "review_needed" as const,
    decodedOriginalPoints: false as const, validatesAllPointCorrespondences: false as const, importsGeometry: false as const,
  };
}

export async function runSurveyVerifyConversion(args: readonly string[], io: MutinyIo): Promise<number> {
  try {
    const [file, ...flags] = args;
    if (!file || !/\.(?:laz|e57)$/iu.test(file) || !io.streamFile) throw new Error("Use mutiny survey verify-conversion <original.laz | .e57> --converted <file.las> --basis <file.json>.");
    const options = new Map<string, string>();
    for (let i = 0; i < flags.length; i++) {
      const flag = flags[i]!;
      if (options.has(flag)) throw new Error("A survey conversion option is repeated.");
      if (flag === "--json") { options.set(flag, "true"); continue; }
      if (flag !== "--converted" && flag !== "--basis") throw new Error("Unknown survey conversion option.");
      const value = flags[++i];
      if (!value || value.startsWith("--")) throw new Error("Name the converted LAS and its explicit JSON basis.");
      options.set(flag, value);
    }
    const target = options.get("--converted"), basis = options.get("--basis");
    if (!target || !/\.las$/iu.test(target) || !basis || !/\.json$/iu.test(basis)) throw new Error("Name the converted LAS and its explicit JSON basis.");
    const data = await smallBasis(io.streamFile(basis));
    const extension = file.toLowerCase().endsWith(".e57") ? "e57" : "laz";
    const result = await verifySurveyConversion(io.streamFile(file), io.streamFile(target), data, extension);
    io.stdout(JSON.stringify(result, null, 2));
    return result.standing === "declared_controls_match" ? 0 : 1;
  } catch (error) {
    io.stderr(error instanceof Error ? error.message : String(error));
    return 1;
  }
}
