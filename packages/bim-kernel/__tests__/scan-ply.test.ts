/**
 * #5279 slice 2: PLY point clouds are linked like LAS. ASCII and binary little-endian bodies are read for vertex x, y, z
 * and optional red, green, blue, under the same limits and voxel sample. Big-endian, malformed headers, meshes and files
 * with no points are refused with the reason.
 */
import { readScanCloud, scanLinkProblem, ScanReadError, SCAN_LIMITS, writeLas12, writePly, type ScanLink } from "../src";

const LINK: ScanLink = { id: "scan", label: "Test scan", digest: `sha384:${"0".repeat(96)}`, format: "ply", units: "m", basis: { kind: "file_origin" } };
const POINTS: [number, number, number][] = [[0, 0, 0], [1.5, 0.25, 2], [-2, 3, 0.5]];
const COLORS = [10, 20, 30, 200, 100, 0, 255, 255, 255];

const enc = (text: string) => new TextEncoder().encode(text);
/** A PLY file from header lines (without `ply` and `end_header`) and a body. */
function ply(header: readonly string[], body: Uint8Array | string = ""): Uint8Array {
  const head = enc(["ply", ...header, "end_header", ""].join("\n"));
  const rest = typeof body === "string" ? enc(body) : body;
  const out = new Uint8Array(head.byteLength + rest.byteLength);
  out.set(head, 0);
  out.set(rest, head.byteLength);
  return out;
}
const read = (bytes: Uint8Array, link: Partial<ScanLink> = {}) => readScanCloud(bytes, { ...LINK, ...link });

describe("reading a PLY point cloud", () => {
  it.each([
    ["binary little-endian floats", { encoding: "binary_little_endian", type: "float" }],
    ["binary little-endian doubles", { encoding: "binary_little_endian", type: "double" }],
    ["ASCII", { encoding: "ascii", type: "float" }],
  ] as const)("reads %s with their colours, in model mm", (_name, options) => {
    const cloud = read(writePly(POINTS, { ...options, colorsRgb: COLORS, comment: "units: feet (never read)" }));
    expect(cloud).toMatchObject({ format: "ply", version: "1.0", pointFormat: null, encoding: options.encoding, pointCount: 3, units: "m" });
    expect(cloud.crs).toEqual({ records: [], wkt: null, interpreted: false });
    expect(cloud.points).toEqual([0, 0, 0, 1500, 250, 2000, -2000, 3000, 500]);
    expect(cloud.colorsRgb).toEqual(COLORS);
    expect(cloud.headerBounds.min.map((v) => Math.round(v * 1000))).toEqual([-2000, 0, 0]);
    expect(cloud.headerBounds.max.map((v) => Math.round(v * 1000))).toEqual([1500, 3000, 2000]);
    expect(cloud.boundsMm).toEqual({ min: [-2000, 0, 0], max: [1500, 3000, 2000] });
  });

  it("applies the stated unit and basis, and leaves colours out when the file has none", () => {
    const cloud = read(writePly([[1000, 0, 0]], { encoding: "ascii" }), { units: "mm", basis: { kind: "stated", translationMm: { x: 10, y: 20, z: 30 }, rotationDeg: 90 } });
    expect(cloud.points).toEqual([10, 1020, 30]);
    expect(cloud.colorsRgb).toBeUndefined();
  });

  it("samples on the same voxel grid as LAS, growing it until the sample fits", () => {
    const points: [number, number, number][] = [];
    for (let i = 0; i < 80; i++) for (let j = 0; j < 80; j++) points.push([i * 0.01, j * 0.01, 0]);
    const las = readScanCloud(writeLas12(points), { ...LINK, format: "las" }, { samplePoints: 100 });
    const cloud = read(writePly(points, { type: "double" }));
    const capped = readScanCloud(writePly(points, { type: "double" }), LINK, { samplePoints: 100 });
    expect(cloud.points.length / 3).toBeLessThanOrEqual(SCAN_LIMITS.samplePoints);
    expect(capped.points.length / 3).toBeLessThanOrEqual(100);
    expect(capped.voxelMm).toBeGreaterThan(20);
    expect(capped.voxelMm).toBe(las.voxelMm);
    expect(capped.points.length).toBe(las.points.length);
  });

  it("reads ushort colours by their high byte and float colours from 0 to 1", () => {
    const header = ["format ascii 1.0", "element vertex 2", "property float x", "property float y", "property float z"];
    const shorts = read(ply([...header, "property ushort red", "property ushort green", "property ushort blue"], "0 0 0 65535 256 255\n1 1 1 0 512 1024\n"));
    expect(shorts.colorsRgb).toEqual([255, 1, 0, 0, 2, 4]);
    const floats = read(ply([...header, "property float red", "property float green", "property float blue"], "0 0 0 1 0.5 0\n1 1 1 2 -1 0.2\n"));
    expect(floats.colorsRgb).toEqual([255, 128, 0, 255, 0, 51]);
  });

  it("skips fixed-size elements before the vertices and any element after them", () => {
    const body = new Uint8Array(4 + 2 * 12 + 3);
    const v = new DataView(body.buffer);
    v.setUint32(0, 7, true); // one "info" record before the vertices
    [[1, 2, 3], [4, 5, 6]].forEach((p, i) => p.forEach((c, a) => v.setFloat32(4 + i * 12 + a * 4, c, true)));
    body.set([1, 2, 3], 28); // the "camera" element after the vertices
    const header = ["format binary_little_endian 1.0", "comment made up", "obj_info test", "element info 1", "property uint id", "element vertex 2", "property float x", "property float y", "property float z", "element camera 1", "property uchar a", "property uchar b", "property uchar c"];
    expect(read(ply(header, body)).points).toEqual([1000, 2000, 3000, 4000, 5000, 6000]);
    const ascii = ["format ascii 1.0", "element info 2", "property list uchar int ids", "element vertex 1", "property double x", "property double y", "property double z", "element face 0", "property list uchar int vertex_indices"];
    expect(read(ply(ascii, "3 1 2 3\n0\n\n0.5 -0.5 1e-3\n")).points).toEqual([500, -500, 1]);
  });

  it("accepts CRLF line ends in an ASCII file", () => {
    const bytes = enc("ply\r\nformat ascii 1.0\r\nelement vertex 1\r\nproperty float x\r\nproperty float y\r\nproperty float z\r\nend_header\r\n1 2 3\r\n");
    expect(read(bytes).points).toEqual([1000, 2000, 3000]);
  });
});

describe("refusing a PLY file it can't read as a point cloud", () => {
  const xyz = ["element vertex 1", "property float x", "property float y", "property float z"];
  const refuses = (bytes: Uint8Array, why: RegExp) => {
    expect(() => read(bytes)).toThrow(ScanReadError);
    expect(() => read(bytes)).toThrow(why);
  };

  it("refuses big-endian binary", () => {
    refuses(ply(["format binary_big_endian 1.0", ...xyz], new Uint8Array(12)), /big-endian binary PLY/);
  });

  it("refuses a mesh, with or without its vertices", () => {
    const faces = ["element face 2", "property list uchar int vertex_indices"];
    refuses(ply(["format ascii 1.0", ...xyz, ...faces], "0 0 0\n3 0 0 0\n3 0 0 0\n"), /is a PLY mesh: it lists 2 faces/);
    refuses(ply(["format ascii 1.0", "element vertex 0", "property float x", "property float y", "property float z", ...faces], "3 0 0 0\n3 0 0 0\n"), /PLY mesh/);
    refuses(ply(["format binary_little_endian 1.0", "element face 1", "property list uchar int vertex_indices"], new Uint8Array(13)), /PLY mesh/);
  });

  it("refuses a file with no points", () => {
    refuses(ply(["format ascii 1.0", "element vertex 0", "property float x", "property float y", "property float z"]), /holds no vertex points/);
    refuses(ply(["format ascii 1.0", "element edge 1", "property int a"], "1\n"), /holds no vertex points/);
  });

  it("refuses a malformed header", () => {
    refuses(enc("solid cube\nendsolid\n"), /is not a PLY file/);
    refuses(enc(`ply\nformat ascii 1.0\n${"comment padding\n".repeat(5000)}`), /no end_header line in its first 64 KiB/);
    refuses(ply([...xyz]), /format line is missing or not first/);
    refuses(ply(["format ascii 2.0", ...xyz]), /only PLY 1.0/);
    refuses(ply(["format ascii 1.0", "format ascii 1.0", ...xyz]), /format line is missing, repeated or malformed/);
    refuses(ply(["format ascii 1.0", "element vertex -1"]), /element line is malformed/);
    refuses(ply(["format ascii 1.0", "element vertex 1", "property quad x"]), /property line is malformed/);
    refuses(ply(["format ascii 1.0", "element vertex 1", "property list float int x"]), /property line is malformed/);
    refuses(ply(["format ascii 1.0", "property float x"]), /property line is malformed/);
    refuses(ply(["format ascii 1.0", ...xyz, "property float x"]), /lists property x twice/);
    refuses(ply(["format ascii 1.0", ...xyz, "element vertex 1"]), /lists element vertex twice/);
    refuses(ply(["format ascii 1.0", "texture foo.png", ...xyz]), /a line it can't read: texture/);
    refuses(ply(["format ascii 1.0", "comment caf\u00e9", ...xyz], "0 0 0\n"), /not plain text/);
    refuses(ply(["format ascii 1.0", "element vertex 1", "property float x", "property float y"], "0 0\n"), /needs x, y and z/);
    refuses(ply(["format ascii 1.0", ...xyz, "property list uchar int n"], "0 0 0 0\n"), /vertex element has a list property/);
    refuses(ply(["format ascii 1.0", ...xyz, "property int red", "property int green", "property int blue"], "0 0 0 1 2 3\n"), /must be uchar, ushort, float or double/);
  });

  it("refuses a file over the point limit before reading its body", () => {
    refuses(ply(["format binary_little_endian 1.0", `element vertex ${SCAN_LIMITS.points + 1}`, "property float x", "property float y", "property float z"]), /1 to 10,000,000 points/);
  });

  it("refuses a body that ends early or holds values that aren't numbers", () => {
    refuses(ply(["format binary_little_endian 1.0", ...xyz], new Uint8Array(11)), /ends before its last point/);
    refuses(ply(["format binary_little_endian 1.0", "element info 1", "property list uchar int ids", ...xyz], new Uint8Array(20)), /before the vertices has a list property/);
    const nan = new Uint8Array(12);
    new DataView(nan.buffer).setFloat32(4, Number.NaN, true);
    refuses(ply(["format binary_little_endian 1.0", ...xyz], nan), /vertex 1 has a coordinate that isn't a finite number/);
    refuses(ply(["format ascii 1.0", "element vertex 2", "property float x", "property float y", "property float z"], "0 0 0\n"), /ends before its last point/);
    refuses(ply(["format ascii 1.0", ...xyz], "0 0\n"), /vertex 1 has 2 values; the header lists 3/);
    refuses(ply(["format ascii 1.0", ...xyz], "0 0 nan\n"), /isn't a number/);
    refuses(ply(["format ascii 1.0", ...xyz], "0 0x10 0\n"), /isn't a number/);
    refuses(ply(["format ascii 1.0", ...xyz, "property uchar red", "property uchar green", "property uchar blue"], "0 0 0 300 0 0\n"), /colour out of its type's range/);
    refuses(ply(["format ascii 1.0", ...xyz], `${"0 ".repeat(600)}\n`), /over 1024 bytes/);
    refuses(writePly([[500_000, 4_000_000, 10]]), /100 km/);
  });

  it("refuses a LAS file linked as PLY, and a PLY file linked as LAS", () => {
    refuses(writeLas12([[0, 0, 0]]), /is not a PLY file/);
    expect(() => readScanCloud(writePly([[0, 0, 0]]), { ...LINK, format: "las" })).toThrow(/is not a LAS file/);
  });

  it("names the formats it reads when a link states another", () => {
    expect(scanLinkProblem(LINK)).toBeNull();
    expect(scanLinkProblem({ ...LINK, format: "e57" as never })).toMatch(/only uncompressed LAS and PLY are read/);
  });
});
