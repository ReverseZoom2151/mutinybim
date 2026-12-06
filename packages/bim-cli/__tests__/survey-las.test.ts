/** @jest-environment node */
import { createHash } from "node:crypto";
import { inspectSurveyLas } from "../src/survey-las";
import { runMutiny } from "../src/cli";

const digest = (data: Uint8Array) => `sha512:${createHash("sha512").update(data).digest("hex")}`;

function fixture(minor = 2, extended = false) {
  const size = minor === 4 ? 375 : 227;
  const format = minor === 4 ? 6 : 0, length = format === 6 ? 30 : 20;
  const projection = Buffer.from('LOCAL_CS["Synthetic",UNIT["mm",0.001]]\0');
  const header = Buffer.alloc(size);
  header.write("LASF");
  header.writeUInt8(1, 24);
  header.writeUInt8(minor, 25);
  header.writeUInt16LE(size, 94);
  const pointOffset = size + (extended ? 0 : 54 + projection.length);
  header.writeUInt32LE(pointOffset, 96);
  header.writeUInt32LE(extended ? 0 : 1, 100);
  header.writeUInt8(format, 104);
  header.writeUInt16LE(length, 105);
  if (minor === 4) {
    header.writeUInt16LE(16, 6);
    header.writeBigUInt64LE(3n, 247);
    if (extended) {
      header.writeBigUInt64LE(BigInt(pointOffset + length * 3 + 2), 235);
      header.writeUInt32LE(1, 243);
    }
  } else header.writeUInt32LE(3, 107);
  [0.25, 0.5, 0.125].forEach((value, i) => header.writeDoubleLE(value, 131 + 8 * i));
  [500_000, -10_000, 100].forEach((value, i) => header.writeDoubleLE(value, 155 + 8 * i));
  [500_010, 499_999, -9_980, -10_010, 103, 99].forEach((value, i) => header.writeDoubleLE(value, 179 + 8 * i));
  const points = Buffer.alloc(length * 3);
  [[40, 40, 24], [-4, -20, -8], [0, 0, 0]].forEach((row, i) => row.forEach((value, j) => points.writeInt32LE(value, length * i + j * 4)));
  const meta = Buffer.alloc(extended ? 60 : 54);
  meta.write("LASF_Projection", 2);
  meta.writeUInt16LE(2112, 18);
  if (extended) meta.writeBigUInt64LE(BigInt(projection.length), 20);
  else meta.writeUInt16LE(projection.length, 20);
  return { projection, header, pointOffset, bytes: Buffer.concat(extended
    ? [header, points, Buffer.from("zz"), meta, projection, Buffer.from("!")] : [header, meta, projection, points, Buffer.from("!")]) };
}

async function* chunks(data: Uint8Array, size = 17): AsyncIterable<Uint8Array> {
  for (let i = 0; i < data.length; i += size) yield data.slice(i, i + size);
}

test.each([false, true])("streamed LAS retains exact world scales, bounds and original projection bytes (EVLR %s)", async (extended) => {
  const { bytes, projection } = fixture(extended ? 4 : 2, extended);
  const inspection = await inspectSurveyLas(chunks(bytes));
  expect(inspection.source).toEqual({ byteLength: bytes.length, digest: digest(bytes) });
  expect(inspection).toMatchObject({
    pointCount: 3, extent: { min: [499_999, -10_010, 99], max: [500_010, -9_980, 103] },
    headerExtent: { agrees: true }, importsGeometry: false,
    coordinateFrame: { status: "unresolved", units: "as_recorded_not_inferred", offset: [500_000, -10_000, 100], scale: [0.25, 0.5, 0.125],
      projectionRecords: [{ kind: extended ? "evlr" : "vlr", bytes: projection.length, recordId: 2112, digest: digest(projection) }] },
    samples: [{ point: 1, xyz: [500_010, -9_980, 103] }, { point: 2, xyz: [499_999, -10_010, 99] }, { point: 3, xyz: [500_000, -10_000, 100] }],
    uninterpretedGapBytes: extended ? 2 : 0, uninterpretedTrailingBytes: 1,
  });
  const { byteOffset } = inspection.coordinateFrame.projectionRecords[0]!;
  expect(bytes.subarray(byteOffset, byteOffset + projection.length)).toEqual(projection);
});

test("never trusts header extrema, overlapping metadata, compressed data or an excessive point count", async () => {
  const fixtureBytes = fixture().bytes;
  const edit = (change: (data: Buffer) => void) => {
    const b = Buffer.from(fixtureBytes);
    change(b);
    return inspectSurveyLas(chunks(b));
  };
  await expect(edit((b) => b.writeDoubleLE(500_011, 179))).resolves.toMatchObject({ headerExtent: { agrees: false } });
  await expect(edit((b) => b.writeUInt16LE(65535, 247))).rejects.toThrow("crosses its declared boundary");
  await expect(edit((b) => b.writeUInt8(128, 104))).rejects.toThrow("Compressed LAZ");
  await expect(edit((b) => b.writeUInt32LE(10_000_001, 107))).rejects.toThrow("10,000,000");
  await expect(edit((b) => b.writeDoubleLE(0, 131))).rejects.toThrow("scale");
  await expect(inspectSurveyLas(chunks(fixtureBytes.subarray(0, -3)))).rejects.toThrow("ends before");
});

test("a LAS 1.4 point format cannot carry the wrong metadata flag or legacy count", async () => {
  const noWkt = fixture(4, true).bytes;
  const doubleCount = Buffer.from(noWkt);
  noWkt.writeUInt16LE(0, 6);
  await expect(inspectSurveyLas(chunks(noWkt))).rejects.toThrow("WKT flag");
  doubleCount.writeUInt32LE(2, 107);
  await expect(inspectSurveyLas(chunks(doubleCount))).rejects.toThrow("counts conflict");
});

test("the survey CLI only reads the supported explicit stream and never writes a model or an output file", async () => {
  const { bytes } = fixture();
  const out: string[] = [], err: string[] = [];
  const streamFile = jest.fn(() => chunks(bytes));
  const io = { repoRoot: ".", readFile: jest.fn(), readFileIfExists: jest.fn(), writeFile: jest.fn(),
    streamFile, stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s) };
  expect(await runMutiny(["survey", "inspect", "synthetic.las", "--json"], io)).toBe(0);
  expect(JSON.parse(out[0]!)).toMatchObject({ source: { digest: digest(bytes) }, pointCount: 3 });
  for (const ext of ["laz", "e57"]) expect(await runMutiny(["survey", "inspect", `synthetic.${ext}`], io)).toBe(1);
  expect(err.every((s) => s.includes("Keep the original"))).toBe(true);
  expect(streamFile).toHaveBeenCalledTimes(1);
  expect(io.readFile).not.toHaveBeenCalled();
  expect(io.writeFile).not.toHaveBeenCalled();
});
