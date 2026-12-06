/** @jest-environment node */
import { createHash } from "node:crypto";
import { readSurveyConversionPlan } from "@permitzip/bim-kernel";
import { verifySurveyConversion } from "../src/survey-conversion";
import { runMutiny } from "../src/cli";

const digest = (bytes: Uint8Array) => `sha512:${createHash("sha512").update(bytes).digest("hex")}`;
const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
const body = [[100, -200, 15], [100, -198, 15], [97, -200, 16], [102, -195, 13]];
function las(points = body) {
  const b = Buffer.alloc(227 + points.length * 20);
  b.write("LASF");
  b.writeUInt8(1, 24); b.writeUInt8(2, 25);
  b.writeUInt16LE(227, 94); b.writeUInt32LE(227, 96); b.writeUInt16LE(20, 105); b.writeUInt32LE(points.length, 107);
  [0.001, 0.001, 0.001].forEach((value, i) => b.writeDoubleLE(value, 131 + i * 8));
  for (let axis = 0; axis < 3; axis++) {
    b.writeDoubleLE(Math.max(...points.map((p) => p[axis]!)), 179 + axis * 16);
    b.writeDoubleLE(Math.min(...points.map((p) => p[axis]!)), 187 + axis * 16);
  }
  points.forEach((point, i) => point.forEach((v, j) => b.writeInt32LE(Math.round(v * 1000), 227 + 20 * i + 4 * j)));
  return b;
}

// Only enough header structure to test streamed custody checks, not a purported encoded scan.
function originalHeader() {
  const e = Buffer.alloc(72);
  e.write("ASTM-E57"); e.writeUInt32LE(1, 8); e.writeBigUInt64LE(72n, 16);
  e.writeBigUInt64LE(48n, 24); e.writeBigUInt64LE(24n, 32); e.writeBigUInt64LE(1024n, 40);
  return e;
}
async function* stream(bytes: Uint8Array) {
  for (let i = 0; i < bytes.length; i += 29) yield bytes.slice(i, i + 29);
}
const original = originalHeader(), converted = las(), unit = { horizontal: "m", vertical: "m" };
const input = {
  format: "mutiny-survey-conversion-v1", original: { format: "e57", digest: digest(original), declaredPoints: 4, scanIndex: 0 },
  converted: { digest: digest(converted), unit }, source: { unit, frame: "survey-local-xyz" },
  datum: { projectedCrs: "LOCAL:1001", horizontalDatum: "Grid-A", verticalDatum: "Datum-A" },
  conversionRef: "synthetic-conversion-A", independentSourceReadRef: "synthetic-survey-control-A",
  placement: { rotationRowMajor: [0, -1, 0, 1, 0, 0, 0, 0, 1], translateMm: [100_000, -200_000, 15_000] },
  toleranceMm: 0.5,
  control: [
    { id: "A", sourcePoint: 1, targetPoint: 1, originalXyz: [0, 0, 0] },
    { id: "B", sourcePoint: 2, targetPoint: 2, originalXyz: [2, 0, 0] }, // Not a default LAS sample.
    { id: "C", sourcePoint: 3, targetPoint: 3, originalXyz: [0, 3, 1] },
  ],
};

test("checks exact bytes and independent named conversion controls under an explicit rigid pose", async () => {
  const basis = encode(input);
  const result = await verifySurveyConversion(stream(original), stream(converted), basis);
  expect(result).toMatchObject({
    basisDigest: digest(basis), standing: "declared_controls_match", importsGeometry: false,
    decodedOriginalPoints: false, validatesAllPointCorrespondences: false,
    selection: { scanIndex: 0, originalPointCountBasis: "independent_source_declaration" },
    original: { digest: input.original.digest, layoutCheck: "header_and_exact_bytes_only" },
    converted: { digest: input.converted.digest, pointCount: 4 },
    coordinateBasis: { standing: "declared_not_geodetically_validated" },
    controls: [
      { id: "A", expectedTargetMm: [100000, -200000, 15000], residualMm: 0 },
      { id: "B", targetPoint: 2, expectedTargetMm: [100000, -198000, 15000], standing: "matched" },
      { id: "C", expectedTargetMm: [97000, -200000, 16000], standing: "matched" },
    ],
  });
});

test("wrong exact files refuse, while a re-pinned altered coordinate is still caught", async () => {
  const old = Buffer.from(original); old[68] = 2;
  const shifted = las([[100, -200, 15], [100, -197.96, 15], ...body.slice(2)]);
  await expect(verifySurveyConversion(stream(old), stream(converted), encode(input))).rejects.toThrow("original survey bytes");
  await expect(verifySurveyConversion(stream(original), stream(shifted), encode(input))).rejects.toThrow("converted LAS bytes");
  const exact = { ...input, converted: { ...input.converted, digest: digest(shifted) } };
  const result = await verifySurveyConversion(stream(original), stream(shifted), encode(exact));
  expect(result).toMatchObject({ standing: "review_needed", controls: [{ standing: "matched" }, { standing: "outside_tolerance" }, { standing: "matched" }] });
  expect(result.controls[1]?.residualMm).toBeCloseTo(40);
});

test("rejects a mirrored orientation, collinear controls, and an implicit datum shift", () => {
  expect(() => readSurveyConversionPlan({ ...input, placement: { ...input.placement, rotationRowMajor: [-1, 0, 0, 0, 1, 0, 0, 0, 1] } })).toThrow("proper rigid");
  const control = input.control.map((row, i) => ({ ...row, originalXyz: [i * 2, 0, 0] }));
  expect(() => readSurveyConversionPlan({ ...input, control })).toThrow("non-collinear");
  expect(() => readSurveyConversionPlan({ ...input, source: { ...input.source, frame: "declared-projected-enu" } })).toThrow("same declared datum");
});

test("LAZ count mismatch and uncompressed bytes never validate the retained source", async () => {
  const laz = Buffer.from(converted);
  laz.writeUInt8(0x80, 104);
  const data = { ...input, original: { format: "laz", digest: digest(laz), declaredPoints: 5 } };
  await expect(verifySurveyConversion(stream(laz), stream(converted), encode(data))).rejects.toThrow("header count");
  await expect(verifySurveyConversion(stream(converted), stream(converted), encode({ ...data, original: { ...data.original, digest: digest(converted) } })))
    .rejects.toThrow("compressed LAZ");
});

test("the verification command returns a receipt without writing either file", async () => {
  const data = new Map([["source.e57", original], ["copy.las", converted], ["basis.json", encode(input)]]);
  const out: string[] = [];
  const io = { repoRoot: ".", readFile: jest.fn(), readFileIfExists: jest.fn(), writeFile: jest.fn(),
    streamFile: jest.fn((file: string) => stream(data.get(file)!)), stdout: (s: string) => out.push(s), stderr: jest.fn() };
  expect(await runMutiny(["survey", "verify-conversion", "source.e57", "--converted", "copy.las", "--basis", "basis.json"], io)).toBe(0);
  expect(JSON.parse(out[0]!)).toMatchObject({ standing: "declared_controls_match" });
  expect(io.streamFile.mock.calls.flat()).toEqual(["basis.json", "source.e57", "copy.las"]);
  expect(io.writeFile).not.toHaveBeenCalled();
});
