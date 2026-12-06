/** @jest-environment node */
import { createHash } from "node:crypto";
import { inspectDelimitedSurvey, inspectSurveyPly } from "../src/survey-points";
import { runMutiny } from "../src/cli";

const digest = (data: Uint8Array) => `sha512:${createHash("sha512").update(data).digest("hex")}`;
async function* stream(data: Uint8Array, size = 5): AsyncIterable<Uint8Array> {
  for (let i = 0; i < data.length; i += size) yield data.slice(i, i + size);
}
const header = (format: string) => Buffer.from([
  "ply", `format ${format} 1.0`, "comment Metadata not interpreted", "element vertex 2",
  "property double y", "property uchar red", "property short x", "property float z",
  "element face 0", "property list uchar int vertex_indices", "end_header", "",
].join("\r\n"));
const rows = [[9750.25, 255, -12, 72.5], [9751.5, 0, 40, -42.125]] as const;
function ply(format: "ascii" | "binary_little_endian" | "binary_big_endian") {
  if (format === "ascii") return Buffer.concat([header(format), Buffer.from(rows.map((row) => row.join(" ")).join("\n"))]);
  const data = Buffer.alloc(15 * rows.length);
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const le = format === "binary_little_endian";
  rows.forEach(([y, red, x, z], row) => {
    const at = row * 15;
    v.setFloat64(at, y, le);
    v.setUint8(at + 8, red);
    v.setInt16(at + 9, x, le);
    v.setFloat32(at + 11, z, le);
  });
  return Buffer.concat([header(format), data]);
}

test.each(["ascii", "binary_little_endian", "binary_big_endian"] as const)("reads named PLY vertices in source units (%s)", async (format) => {
  const bytes = ply(format);
  expect(await inspectSurveyPly(stream(bytes))).toMatchObject({
    source: { byteLength: bytes.length, digest: digest(bytes) }, format, pointCount: 2, importsGeometry: false,
    coordinateFrame: { status: "unresolved", units: "as_recorded_not_inferred" },
    extent: { min: [-12, 9750.25, -42.125], max: [40, 9751.5, 72.5] },
    samples: [{ point: 1, xyz: [-12, 9750.25, 72.5] }, { point: 2, xyz: [40, 9751.5, -42.125] }],
  });
});

test("refuses PLY meshes, incomplete coordinates, out-of-range scalars and trailing binary records", async () => {
  const text = ply("ascii").toString("utf8");
  await expect(inspectSurveyPly(stream(Buffer.from(text.replace("face 0", "face 1"))))).rejects.toThrow("Export just the vertices");
  await expect(inspectSurveyPly(stream(Buffer.from(text.replace("property short x", "property short w"))))).rejects.toThrow("named x,y,z");
  await expect(inspectSurveyPly(stream(Buffer.from(text.replace("255", "256"))))).rejects.toThrow("declared type");
  const bytes = ply("binary_big_endian");
  await expect(inspectSurveyPly(stream(bytes.subarray(0, -1)))).rejects.toThrow("ends before");
  await expect(inspectSurveyPly(stream(Buffer.concat([bytes, Buffer.from([1])])))).rejects.toThrow("extra bytes");
});

test("explicit CSV and XYZ columns are not assumed from order, labels or the first line", async () => {
  const csv = Buffer.from('\uFEFF"tag, source",north,up,east\r\n"field ""A""",123,8.5,456.01\nlabel,124,-7,4.0e2');
  const points = await inspectDelimitedSurvey(stream(csv), "csv", [4, 2, 3], true);
  expect(points).toMatchObject({ source: { byteLength: csv.length, digest: digest(csv) }, format: "csv", columns: [4, 2, 3], header: true,
    extent: { min: [400, 123, -7], max: [456.01, 124, 8.5] }, pointCount: 2 });
  expect(await inspectDelimitedSurvey(stream(Buffer.from("8\t456\t123    43\n5\t478\t128    99\n")), "xyz", [2, 3, 1], false))
    .toMatchObject({ extent: { min: [456, 123, 5], max: [478, 128, 8] }, pointCount: 2 });
});

test("text never accepts ambiguous mappings, broken quotes, malformed values or row sizes", async () => {
  const read = (str: string) => inspectDelimitedSurvey(stream(Buffer.from(str)), "csv", [1, 2, 3], false);
  await expect(read("1,2,")).rejects.toThrow("nonnumeric");
  await expect(read("1,2,0xFF")).rejects.toThrow("nonnumeric");
  await expect(read("1,2,1e999")).rejects.toThrow("nonfinite");
  await expect(read("1,2,3\n2,3,4,5")).rejects.toThrow("inconsistent columns");
  await expect(read('1,2,3,"open\nquote"')).rejects.toThrow("single-line");
  await expect(read("1,2," + "9".repeat(4097))).rejects.toThrow("4096");
  await expect(inspectDelimitedSurvey(stream(Buffer.from("1,2,3")), "csv", [1, 1, 3], false)).rejects.toThrow("distinct");
});

test("CLI selects the explicit text reader or declared PLY layout without any whole-file read or model write", async () => {
  const out: string[] = [], err: string[] = [];
  const io = { repoRoot: ".", readFile: jest.fn(), readFileIfExists: jest.fn(), writeFile: jest.fn(),
    streamFile: jest.fn((path: string) => stream(path.endsWith(".ply") ? ply("binary_little_endian") : Buffer.from("12 60 8"))),
    stdout: (s: string) => out.push(s), stderr: (s: string) => err.push(s) };
  expect(await runMutiny(["survey", "inspect", "site.xyz"], io)).toBe(1);
  expect(err[0]).toContain("explicit 1-based");
  expect(io.streamFile).not.toHaveBeenCalled();
  expect(await runMutiny(["survey", "inspect", "site.xyz", "--columns", "2,1,3"], io)).toBe(0);
  expect(JSON.parse(out[0]!)).toMatchObject({ samples: [{ xyz: [60, 12, 8] }] });
  expect(await runMutiny(["survey", "inspect", "site.ply"], io)).toBe(0);
  expect(JSON.parse(out[1]!)).toMatchObject({ schema: "mutiny-ply-inspection-v1", pointCount: 2 });
  expect(io.readFile).not.toHaveBeenCalled();
  expect(io.writeFile).not.toHaveBeenCalled();
});
